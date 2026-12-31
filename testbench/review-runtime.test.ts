import { test } from 'node:test'
import assert from 'node:assert/strict'
import { trustedImage } from '../packaging/review-images.mjs'
import { hash } from 'node:crypto'
import { buildDiskPlan } from '../packaging/review-disk.mjs'
import {
  openReviewDisk,
  validateDisk,
} from '../dist/runtime/packages/session/review-disk.mjs'
import {
  reviewManifest,
  encodeReview,
} from '../dist/runtime/packages/protocol/review.mjs'
import { guestOptions as options } from '../dist/runtime/packages/session/options.mjs'
import { createKernel, BaseDisk } from 'unkernel/node'
import {
  installReview,
  runServices,
} from '../dist/runtime/packages/session/review-runtime.mjs'
import { requestService } from '../dist/runtime/packages/session/review-http.mjs'
import { createAppServer } from '../dist/runtime/packages/session/app.mjs'

const guestOptions = options as (
  input: unknown,
  origin: string,
) => { review?: { disk: { url: string } }; memoryMiB: number }
const source = 'https://potty.invalid'
const image = Uint8Array.from({ length: 4096 * 8 }, (_, n) => n % 249)
const disk = buildDiskPlan(image, '/base.erofs', [
  [4096, 4096],
  [4096 * 5, 4096],
])
const app = {
  argv: ['/usr/local/bin/node', 'index.js'],
  port: 3000,
  paths: ['/api'],
  health: '/api/ready',
}
const script = new TextEncoder().encode(
  "require('node:http').createServer((req,res)=>{ res.end(require('fs').readFileSync('message','utf8')) }).listen(Number(process.env.PORT),'127.0.0.1')",
)
const manifest = reviewManifest({
  version: 1,
  runtime: 'node',
  services: {
    api: app,
    backend: { ...app, port: 8000, paths: ['/other'], dependsOn: ['api'] },
  },
  preview: { service: 'api' },
  editable: ['message'],
})
const files = [
  { path: 'dist/index.html', bytes: Uint8Array.of(1) },
  { path: 'server/index.js', bytes: script },
  { path: 'server/message', bytes: new TextEncoder().encode('hello') },
]
const bytes = encodeReview(manifest, files)
const review = { bytes, sha256: hash('sha256', bytes), disk, mode: 'review' }

test('private review guest options never inherit credentials, work files or a host network', () => {
  const valid = guestOptions({ review }, source)
  assert.equal(valid.review!.disk.url, source + disk.url)
  assert.equal(valid.memoryMiB, 384)
  for (const extra of [
    { workFiles: [] },
    { distro: '/alpine' },
    { proxy: {} },
    { netbird: {} },
    { iroh: {} },
    { app: {} },
    { network: {} },
    { internet: {} },
    { tools: [{}] },
  ])
    assert.throws(() => guestOptions({ review, ...extra }, source), /review/i)
  for (const extra of [
    { bytes: new Uint8Array() },
    { mode: 'local' },
    { startup: 'continue' },
    { startup: null },
    { sha256: 'bad' },
    { disk: { ...disk, url: 'https://other.invalid/disk' } },
  ])
    assert.throws(() =>
      guestOptions({ review: { ...review, ...extra } }, source),
    )
})

test('verified disk joins split reads and shares in-flight reads. Bad ranges fail closed', async (t) => {
  const plan = validateDisk(disk, (path: string) => source + path)
  let calls = 0
  let corrupt = false
  const get = async (url: string, options: RequestInit) => {
    calls++
    assert.equal(url, source + disk.url)
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    const [, lo, hi] = new Headers(options.headers)
      .get('range')!
      .match(/^bytes=(\d+)-(\d+)$/)!
    const data = image.slice(Number(lo), Number(hi) + 1)
    if (corrupt) data.fill(0)
    return new Response(data, {
      status: 206,
      headers: {
        'content-range': 'bytes ' + lo + '-' + hi + '/' + image.length,
      },
    })
  }
  t.mock.method(globalThis, 'fetch', get)
  const { base } = openReviewDisk(plan, { cache: false, prefetch: false })
  const [a, b] = await Promise.all([
    base.read(3000, 8192),
    base.read(3000, 8192),
  ])
  assert.equal(calls, 3)
  assert.deepEqual(a, image.slice(3000, 11192))
  assert.deepEqual(b, a)
  await assert.rejects(base.read(32765, 10))
  corrupt = true
  await assert.rejects(base.read(31000, 1024), /digest/)
  corrupt = false
  assert.deepEqual(await base.read(31000, 1024), image.slice(31000, 32024))
  for (const value of [
    { bytes: 100 },
    { sha256: 'example' },
    { ranges: [] },
    { prefetch: [-1] },
    { prefetch: [1, 1] },
  ])
    assert.throws(() => validateDisk({ ...disk, ...value }, String))
})

test('HTTP service transport delivers pulls, cancellations and reset boundaries', async (t) => {
  const requests = new MessageChannel()
  const generation = new AbortController()
  let cancelled = 0
  const server = createAppServer(async (path: string, init: RequestInit) => {
    if (path === '/stream')
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(Uint8Array.of(9))
          },
          cancel() {
            cancelled++
          },
        }),
      )
    return new Response(init.body, {
      status: 201,
      headers: { 'x-result': 'ok' },
    })
  })
  server.serve(requests.port1)
  t.after(() => {
    generation.abort()
    server.cancelAll()
    requests.port1.close()
    requests.port2.close()
  })
  const call = (req: Request) =>
    requestService(requests.port2, req, generation.signal)
  const request = new Request('http://localhost/api', {
    method: 'POST',
    body: 'hello',
  })
  const result = await call(request)
  assert.equal(result.status, 201)
  assert.equal(await result.text(), 'hello')
  assert.equal(result.headers.get('x-result'), 'ok')
  await assert.rejects(call(new Request('https://elsewhere.invalid/api')))
  const stream = await call(new Request('http://localhost/stream'))
  const reader = stream.body!.getReader()
  assert.deepEqual((await reader.read()).value, Uint8Array.of(9))
  const pending = reader.read()
  server.cancelAll()
  await assert.rejects(pending, /reset/)
  assert.equal(cancelled, 1)
  await assert.rejects(call(new Request('http://localhost/api')), /reset/)
  generation.abort()
  await assert.rejects(call(new Request('http://localhost/api')), /abort/i)
})

test(
  'install, edit, restart and restore two real guest services',
  { skip: !process.env.POTTY_REVIEW_VM_TEST, timeout: 120_000 },
  async (t) => {
    const { image: data } = trustedImage('node')
    const distro = new BaseDisk({
      size: data.length,
      identity: hash('sha256', data),
      read: (off, len) => data.subarray(off, off + len),
    })
    const machine = { worker: false, cpus: 1, memoryMiB: 384, distro } as const
    let vm = await createKernel(machine)
    t.after(async () => {
      await vm.stop()
    })
    await installReview(vm, files)
    const owner = await runServices(vm, manifest, false)
    const call = async (port: number) =>
      (await vm.fetch('http://localhost:' + port + '/')).text()
    for (const port of [3000, 8000]) assert.equal(await call(port), 'hello')
    const snapshot = await vm.snapshot()
    await owner.write('message', new TextEncoder().encode('world'))
    assert.equal(
      new TextDecoder().decode((await owner.files())[0]!.bytes),
      'world',
    )
    await assert.rejects(owner.write('index.js', new Uint8Array()), /selected/)
    await owner.restart('api')
    assert.equal(await call(3000), 'world')
    const replaceScript = async (input: Uint8Array) => {
      const { exitCode } = await vm.exec(
        '/bin/sh',
        ['-c', 'cat > /tmp/potty-app/index.js'],
        { input },
      )
      assert.equal(exitCode, 0)
    }
    await replaceScript(new TextEncoder().encode('invalid syntax'))
    assert.equal(await owner.restart('api'), 'unavailable')
    assert.equal(owner.pids.has('api'), false)
    assert.equal(await call(8000), 'world')
    await replaceScript(script)
    assert.equal(await owner.restart('api'), undefined)
    assert.equal(await call(3000), 'world')
    await vm.stop()
    vm = await createKernel({ ...machine, restore: snapshot })
    assert.equal(await call(3000), 'hello')
    assert.equal(await call(8000), 'hello')
  },
)
test('inspection skips blocked dependents, preserves independent services and refuses transport failures', async () => {
  const starts: string[] = []
  const stops: string[] = []
  let working = false
  let brokenTransport = false
  let pid = 10
  const vm = {
    exec: async (_file: string, args: string[]) => {
      const mode = args[2]
      if (mode === 'start') {
        starts.push(args[5]!)
        return { stdout: String(++pid), exitCode: 0 }
      }
      if (mode === 'check') return { stdout: '', exitCode: 1 }
      if (mode === 'diagnostic')
        return { stdout: 'guest syntax error', exitCode: 0 }
      if (mode === 'stop') {
        stops.push(args[3]!)
        if (brokenTransport) throw Error('Lost cleanup transport')
        return { stdout: '', exitCode: 0 }
      }
      throw Error('Unexpected guest command')
    },
    fetch: async (url: string) => {
      if (url.startsWith('http://localhost:3000/') && !working)
        throw Error('Offline')
      return new Response('ready')
    },
  }
  const graph = reviewManifest({
    version: 1,
    runtime: 'node',
    services: {
      api: app,
      backend: { ...app, port: 8000, paths: ['/other'], dependsOn: ['api'] },
      reports: {
        ...app,
        port: 8001,
        paths: ['/reports'],
        dependsOn: ['backend'],
      },
      worker: { ...app, port: 8002, paths: ['/worker'] },
    },
    preview: { service: 'api' },
  })
  await assert.rejects(
    runServices(vm, graph, false),
    /api failed its readiness check/,
  )
  assert.deepEqual(starts, ['api'])
  starts.length = 0
  const services = await runServices(vm, graph, false, { startup: 'inspect' })
  assert.deepEqual(starts, ['api', 'worker'])
  assert.deepEqual(stops, ['12'])
  assert.deepEqual([...services.pids.keys()], ['worker'])
  await assert.rejects(services.restart('backend'), /dependency/i)
  assert.deepEqual(starts, ['api', 'worker'])
  assert.equal(await services.restart('api'), 'unavailable')
  assert.deepEqual(stops, ['12', '14'])
  working = true
  await services.restart('api')
  await services.restart('backend')
  await services.restart('reports')
  assert.equal(services.pids.size, 4)
  assert.deepEqual(starts, [
    'api',
    'worker',
    'api',
    'api',
    'backend',
    'reports',
  ])
  working = false
  brokenTransport = true
  await assert.rejects(
    runServices(vm, graph, false, { startup: 'inspect' }),
    /Lost cleanup transport/,
  )
})
