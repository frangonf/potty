import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  WorkFiles,
  executeRecipe,
} from '../dist/runtime/packages/session/work-files.mjs'
import { guestOptions as options } from '../dist/runtime/packages/session/options.mjs'
import {
  createGuest,
  runGuestRecipe,
} from '../dist/runtime/packages/session/guest.mjs'
import { assertNoDeadlines, settled } from './settled.ts'

const guestOptions =
  options as typeof import('../packages/session/src/options.ts').guestOptions
const origin = 'http://localhost'
const text = (path: string, value: string) => ({
  path,
  bytes: new TextEncoder().encode(value),
})
const pair = [text('actual.txt', 'a'), text('expected.txt', 'b')]

test('work files require the offline built-in guest and reject unsafe restores', () => {
  for (const extra of [
    { distro: '/image' },
    { tools: [{ name: 'tool', url: '/tool', sha256: '0'.repeat(64) }] },
    { internet: { hosts: ['test.invalid'] } },
    { network: { kind: 'direct' as const, endpoint: '/service' } },
    { proxy: { url: 'wss://example.test', hosts: ['test.invalid'] } },
    { netbird: { setupKey: '00000000-0000-0000-0000-000000000001' } },
  ])
    assert.throws(
      () => guestOptions({ workFiles: [], ...extra }, origin),
      /offline/i,
    )
  assert.throws(() =>
    guestOptions({ workFiles: [text('../escape', 'a')] }, origin),
  )
  assert.throws(() => new WorkFiles([...pair, ...pair]))
})

test('selection copies only regular bytes under /work and excludes links, even as parents', () => {
  const file = { path: 'nested/file', bytes: Uint8Array.of(0, 255, 1) }
  const fs = new WorkFiles([...pair, file])
  const result = fs.select([file.path])
  assert.deepEqual(result, [file])
  result[0]!.bytes.fill(0)
  assert.deepEqual(fs.select([file.path]), [file])
  fs.writeLink('/ptr', '/actual.txt')
  fs.writeLink('/other', '/nested')
  for (const path of [
    '../actual.txt',
    '/actual.txt',
    'missing',
    'nested',
    'ptr',
    'other/file',
  ])
    assert.throws(() => fs.select([path]))
  fs.writeFile('/big', new Uint8Array(1024 * 1024))
  assert.throws(() => fs.select(['big', 'actual.txt']))
})

test('selection reads only requested file contents and validates every path first', (t) => {
  const fs = new WorkFiles([...pair, text('extra', 'unselected')])
  const read = t.mock.method(fs, 'readFile')
  assert.throws(() => fs.select(['extra', '../outside']))
  assert.equal(read.mock.callCount(), 0)
  assert.deepEqual(fs.select(['expected.txt', 'actual.txt']), [
    pair[1],
    pair[0],
  ])
  assert.deepEqual(
    read.mock.calls.map((call) => call.arguments[0]),
    ['/expected.txt', '/actual.txt'],
  )
})

test('oversized guest writes and sparse truncation fail before allocation', () => {
  const fs = new WorkFiles([])
  const handle = fs.create('/file', 0o600)
  assert.throws(() => handle.write!(1024 * 1024, Uint8Array.of(1)), {
    code: 'EFBIG',
  })
  assert.throws(() => handle.setattr!({ size: 1024 * 1024 + 1 }), {
    code: 'EFBIG',
  })
  assert.throws(() => fs.setattr('/file', { size: 1024 * 1024 + 1 }), {
    code: 'EFBIG',
  })
  assert.equal(fs.stat('/file')?.size, 0)
})

test('work quotas recover after failed creates, unlink, rename and handle closure', () => {
  const fs = new WorkFiles([])
  for (let i = 0; i < 64; i++) {
    fs.create('/' + i, 0o600).close!()
    assert.throws(() => fs.create('/' + i, 0o600), { code: 'EEXIST' })
  }
  assert.throws(() => fs.create('/extra', 0o600), { code: 'ENOSPC' })
  fs.rename('/0', '/1')
  fs.create('/extra', 0o600).close!()
  const handles = Array.from({ length: 32 }, (_, i) => {
    const path = '/' + (i + 1)
    const handle = fs.open(path, {
      read: true,
      write: true,
      truncate: false,
      append: false,
    })
    fs.remove(path, false)
    return handle
  })
  assert.throws(() => fs.create('/missing', 0o600), { code: 'EMFILE' })
  assert.equal(fs.exists('/missing'), false)
  for (const handle of handles) handle.close!()
  fs.create('/missing', 0o600).close!()
  for (let i = 0; i < 479; i++) fs.mkdir('/d' + i, 0o700)
  assert.throws(() => fs.symlink('/link', '/missing'), { code: 'ENOSPC' })
  fs.remove('/d0', true)
  fs.symlink('/link', '/missing')
})

test('a guest recipe distinguishes normal failure from signals and lost or failed launches', async () => {
  const stdout = Uint8Array.of(0)
  const vm = { exec: async () => ({ exitCode: 1, signal: null, stdout }) }
  assert.deepEqual(await executeRecipe(vm, 'cmp'), { exitCode: 1, stdout })
  const killed = { exec: async () => ({ exitCode: null, signal: 15, stdout }) }
  await assert.rejects(executeRecipe(killed, 'cmp'), /signal 15/i)
  for (const [code, message] of [
    ['ECONNRESET', /lost/i],
    ['EREMOTE', /start/i],
    ['ETIMEDOUT', /timed out/i],
  ] as const) {
    const failed = {
      exec: async () => {
        throw Object.assign(Error(), { code })
      },
    }
    await assert.rejects(executeRecipe(failed, 'cmp'), message)
  }
})

test('guest recipes are one-shot and revocable and file replies must match the request', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  let workers = 0,
    closed = 0
  let stall = false
  class Worker {
    constructor() {
      workers++
    }
    onmessage!: (message: { data: unknown }) => void
    postMessage({
      method,
      request,
      payload,
    }: {
      method: string
      request: number
      payload?: { files?: typeof pair; workFiles?: typeof pair }
    }) {
      if (stall) return
      for (const { bytes } of payload?.files ?? payload?.workFiles ?? [])
        assert.equal(bytes.byteLength, bytes.buffer.byteLength)
      const value =
        method === 'recipe'
          ? { exitCode: 1, stdout: new Uint8Array() }
          : method === 'readWorkFiles'
            ? [pair[1]]
            : undefined
      queueMicrotask(() => this.onmessage({ data: { request, value } }))
    }
    terminate() {
      closed++
    }
  }
  for (const [name, value] of Object.entries({
    Worker,
    location: { origin },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() =>
      previous
        ? Object.defineProperty(globalThis, name, previous)
        : Reflect.deleteProperty(globalThis, name),
    )
  }
  await settled(
    assert.rejects(runGuestRecipe('cmp', [...pair, text('extra', '')])),
  )
  assert.equal(workers, 0)
  const selected = pair.map(({ path }) => ({
    path,
    bytes: Uint8Array.of(10, 65, 66).subarray(1),
  }))
  const guest = await settled(createGuest({ workFiles: selected }))
  await settled(assert.rejects(guest.readWorkFiles!(['actual.txt']), /reply/i))
  await settled(guest.dispose())
  assert.equal((await settled(runGuestRecipe('cmp', selected))).exitCode, 1)
  assert.equal(closed, 2)
  stall = true
  const control = new AbortController()
  const pending = runGuestRecipe('cmp', pair, { signal: control.signal })
  assert.equal(workers, 3)
  control.abort()
  await settled(assert.rejects(pending, /Guest recipe cancelled/))
  assert.equal(closed, 3)
  assertNoDeadlines(t)
})
