// Drive the worker entry with a scripted kernel. The real guest is covered by
// graphics-sdk.ts. No browser, network or Linux process starts here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'

type Settings = {
  signal?: AbortSignal
  distro?: { base: { read(offset: number, size: number): Promise<Uint8Array> } }
}
let boot: (settings: Settings) => Promise<unknown>
Object.assign(globalThis, {
  location: { href: 'https://owner.invalid/worker.mjs' },
  postMessage() {},
  framebufferKernel: (settings: Settings) => boot(settings),
})
registerHooks({
  resolve(name, context, next) {
    if (name !== 'unkernel/web') return next(name, context)
    const stub = `
      export const createKernel = (settings) => globalThis.framebufferKernel(settings)
      export const checkSupport = async () => ({ ok: true, problems: [] })
      export class BaseDisk { constructor(base) { this.base = base } }
      export const BTN_LEFT = 272
      export const domCodeToLinux = () => 30`
    return {
      url: 'data:text/javascript,' + encodeURIComponent(stub),
      shortCircuit: true,
    }
  },
})
const { openFramebuffer } =
  await import('../packages/session/src/framebuffer.ts')

const kernel = readFileSync('node_modules/unkernel/dist/unkernel.wasm')
const block = new Uint8Array(4096)
const digest = hash('sha256', block)
const options = {
  size: { width: 640, height: 360 },
  argv: ['/bin/app'],
  disk: {
    url: './disk.erofs',
    bytes: 4096 * 3,
    sha256: digest,
    ranges: Array.from({ length: 3 }, (): [number, string] => [4096, digest]),
    prefetch: [0, 1],
  },
}
function guest() {
  let stops = 0
  return {
    get stops() {
      return stops
    },
    async stop() {
      stops++
    },
    async spawn() {
      return {
        stdin: new WritableStream(),
        stdout: new ReadableStream(),
        stderr: new ReadableStream(),
        ended: new Promise(() => {}),
      }
    },
  }
}

test('Startup cancellation and disposal stop guest disk transfers', async (t) => {
  const transfers: AbortSignal[] = []
  t.mock.method(
    globalThis,
    'fetch',
    async (url: string, { signal }: { signal: AbortSignal }) => {
      if (url.endsWith('.wasm')) return new Response(kernel)
      transfers.push(signal)
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason)),
      )
    },
  )
  const active = () => transfers.filter((s) => !s.aborted).length

  await t.test('abort while Linux waits for its disk', async () => {
    const owner = new AbortController()
    const reason = Error('closed by the owner')
    boot = async ({ distro }) => distro!.base.read(8192, 4096)
    const opening = openFramebuffer({ ...options, signal: owner.signal })
    const settled = assert.rejects(opening, reason)
    while (transfers.length < 3) await new Promise((r) => setImmediate(r))
    owner.abort(reason)
    await settled
    assert.equal(active(), 0)
  })
  await t.test('the kernel receives the startup signal', async () => {
    const owner = new AbortController()
    const reason = Error('closed during boot')
    const booting = Promise.withResolvers<void>()
    boot = ({ signal }) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(Error('boot stopped')))
        booting.resolve()
      })
    const opening = openFramebuffer({ ...options, signal: owner.signal })
    const settled = assert.rejects(opening, reason)
    await booting.promise
    owner.abort(reason)
    await settled
    assert.equal(active(), 0)
  })
  await t.test('a failed boot', async () => {
    boot = async () => {
      throw Error('no memory')
    }
    await assert.rejects(openFramebuffer(options), /no memory/)
    assert.equal(active(), 0)
  })
  await t.test('dispose and a late owner abort', async () => {
    for (const abort of [false, true]) {
      const owner = new AbortController()
      const vm = guest()
      boot = async () => vm
      const display = await openFramebuffer({
        ...options,
        signal: owner.signal,
      })
      assert.ok(active() > 0)
      if (abort) owner.abort()
      await display.dispose()
      await display.dispose()
      assert.equal(vm.stops, 1)
      assert.equal(active(), 0)
      assert.throws(() => display.key('KeyA', true), /disposed/)
    }
  })
})
