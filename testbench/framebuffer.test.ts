import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import {
  displayOptions,
  displaySize,
  coordinates,
} from '../packages/session/src/framebuffer-options.ts'
import { verifiedBytes } from '../packages/session/src/verified-bytes.ts'

const origin = 'https://owner.invalid/potty/renderer.mjs'
const app = {
  size: { width: 800, height: 450 },
  argv: ['/tmp/studio', 'paint'],
  file: {
    url: './studio',
    sha256: 'a'.repeat(64),
    name: 'studio',
    executable: true,
  },
}
test('A framebuffer launch cannot request network, unverified input or shared file access', () => {
  const prepared = displayOptions(app, origin)
  assert.equal(prepared.kernel, 'https://owner.invalid/potty/unkernel.wasm')
  assert.equal(prepared.file?.url, 'https://owner.invalid/potty/studio')
  assert.notEqual(prepared.argv, app.argv)
  for (const invalid of [
    { argv: [] },
    { argv: ['relative'] },
    { argv: ['/usr/bin/a', '\0'] },
    { argv: ['/bin/echo', ...Array(65).fill('a')] },
    { kernel: 'https://remote.invalid/' },
    { kernel: 'data:text/plain,foo' },
    { kernel: '?secret=1' },
    { memoryMiB: 64 },
    { memoryMiB: 1025 },
    { memoryMiB: Infinity },
    { disk: {} },
    { network: 'internet' },
    { microphone: true },
    { proxy: '127.0.0.1' },
    { file: { ...app.file, name: '../data' } },
    { file: { ...app.file, url: '//external.invalid/x' } },
    { file: { ...app.file, sha256: 'f' } },
    { file: { ...app.file, executable: 'yes' } },
  ])
    assert.throws(() => displayOptions({ ...app, ...invalid } as never, origin))
})
test('Framebuffer bounds and absolute evdev coordinates reject invalid sizes before device calls', () => {
  assert.deepEqual(displaySize(app.size), app.size)
  for (const size of [
    { width: 12, height: 64 },
    { width: 9999, height: 1 },
    { width: 1920, height: 1200 },
    { height: 500, width: 123.9 },
  ])
    assert.throws(() => displaySize(size))
  assert.doesNotThrow(() => coordinates(1, 0))
  for (const n of [Number.NaN, Infinity, -0.01, 1.01])
    assert.throws(() => coordinates(n, 0.5))
})
test('Pinned display assets are bounded after decoding and stop downloading on cancellation', async (t) => {
  const data = new TextEncoder().encode('abc')
  const sha = hash('sha256', data)
  let cancel = false
  const downloader = t.mock.method(
    globalThis,
    'fetch',
    async (_url: string, init: RequestInit) => {
      assert.equal(init.redirect, 'error')
      assert.equal(init.mode, 'same-origin')
      assert.equal(init.credentials, 'omit')
      assert.ok(init.signal)
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(data)
            if (!cancel) c.close()
          },
          cancel() {
            cancel = false
          },
        }),
      )
    },
  )
  const life = new AbortController()
  const options = { signal: life.signal, limit: 3 }
  assert.deepEqual(await verifiedBytes('/file', sha, options), data)
  await assert.rejects(
    verifiedBytes('/file', 'b'.repeat(64), options),
    /digest mismatch/,
  )
  cancel = true
  await assert.rejects(
    verifiedBytes('/file', sha, { ...options, limit: 2 }),
    /size|limit/,
  )
  assert.equal(cancel, false)
  life.abort()
  await assert.rejects(verifiedBytes('/file', sha, options))
  assert.equal(downloader.mock.callCount(), 3)
})
