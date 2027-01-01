import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import {
  installedWasm,
  runtimeStore,
  trimRuntime,
} from '../packages/session/src/review-cache.ts'

const asset = 'https://owner.invalid/potty/'
const bytes = Uint8Array.of(1, 2, 3, 4)
const digest = hash('sha256', bytes)
const input = { url: asset + 'unkernel.wasm', expected: digest, size: 4 }
function storage(t: TestContext) {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  const entries = new Map<string, Response>()
  let quota = false
  const cache = {
    async match(key: string) {
      return entries.get(key)?.clone()
    },
    async keys() {
      return Array.from(entries.keys(), (url) => new Request(url))
    },
    async delete(key: string | Request) {
      return entries.delete(typeof key === 'string' ? key : key.url)
    },
    async put(key: string, res: Response) {
      if (quota) throw Error('Storage quota reached')
      entries.set(key, res)
    },
  } as unknown as Cache
  let opens = 0
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      async open(name: string) {
        assert.equal(name, 'potty-runtime-v1')
        opens++
        return cache
      },
    },
  })
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'caches', before)
    else Reflect.deleteProperty(globalThis, 'caches')
  })
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async (url: string, init: RequestInit) => {
      assert.equal(url, input.url)
      assert.equal(init.redirect, 'error')
      assert.equal(init.mode, 'same-origin')
      assert.equal(init.credentials, 'omit')
      assert.ok(init.signal)
      return new Response(bytes)
    },
  )
  return {
    cache,
    entries,
    fetch,
    full: () => {
      quota = true
    },
    opens: () => opens,
  }
}
test('Only public installed WASM bytes are reused and every cache hit is reverified', async (t) => {
  const { entries, fetch } = storage(t)
  assert.deepEqual(await installedWasm(input), bytes)
  assert.equal(entries.size, 1)
  const [key] = entries.keys()
  assert.equal(key, 'https://owner.invalid/.potty/modules/' + digest)
  assert.deepEqual(
    await installedWasm({ ...input, url: asset + 'v2/unkernel.wasm' }),
    bytes,
  )
  assert.equal(fetch.mock.callCount(), 1)
  for (const fake of [
    Uint8Array.of(3),
    Uint8Array.of(4, 3, 2, 1),
    new Uint8Array(5),
  ]) {
    entries.set(key!, new Response(fake))
    assert.deepEqual(await installedWasm(input), bytes)
    assert.deepEqual(
      new Uint8Array(await entries.get(key!)!.clone().arrayBuffer()),
      bytes,
    )
  }
  assert.equal(fetch.mock.callCount(), 4)
})
test('Cache bypass, denied storage and quota failures all keep integrity checks', async (t) => {
  const lab = storage(t)
  await installedWasm({ ...input, cache: false })
  assert.equal(lab.opens(), 0)
  lab.full()
  assert.deepEqual(await installedWasm(input), bytes)
  assert.equal(lab.entries.size, 0)
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    get() {
      throw Error('No storage')
    },
  })
  assert.equal(await runtimeStore(true), undefined)
  await assert.rejects(
    installedWasm({ ...input, expected: '0'.repeat(64) }),
    /digest mismatch/,
  )
  await assert.rejects(installedWasm({ ...input, size: 3 }), /size/)
  await assert.rejects(installedWasm({ ...input, size: 5 }), /Truncated/)
  assert.equal(lab.entries.size, 0)
})
test('The module cache cannot ingest private publications, app assets, credentials or unlimited downloads', async (t) => {
  const lab = storage(t)
  for (const url of [
    asset + 'app.wasm',
    asset + 'unkernel.wasm?key=1',
    'https://a@owner.invalid/potty/ghostty.wasm',
    'file:///unkernel.wasm',
    '/reviews/aaa.bin',
  ])
    await assert.rejects(installedWasm({ ...input, url }))
  for (const size of [0, 1.2, 16 * 1024 * 1024 + 1])
    await assert.rejects(installedWasm({ ...input, size }))
  assert.equal(lab.fetch.mock.callCount(), 0)
})
test('FIFO eviction is scoped to managed modules and disk blocks and leaves other data intact', async (t) => {
  const { entries, cache } = storage(t)
  const key = (name: string, index: number) =>
    'https://owner.invalid/.potty/' +
    name +
    '/' +
    index.toString(16).padStart(64, '0')
  for (let i = 0; i < 11; i++)
    entries.set(key('modules', i), new Response('wasm'))
  for (let i = 0; i < 522; i++)
    entries.set(key('blocks', i), new Response('disk'))
  entries.set(key('other', 0), new Response('other'))
  await trimRuntime(cache)
  assert.equal(entries.size, 4 + 512 + 1)
  assert.ok(entries.has(key('modules', 10)))
  assert.ok(entries.has(key('blocks', 521)))
  assert.ok(entries.has(key('other', 0)))
  assert.equal(entries.has(key('modules', 6)), false)
  assert.equal(entries.has(key('blocks', 9)), false)
})
