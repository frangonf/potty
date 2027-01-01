import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { getEventListeners } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { encodeReview } from '../dist/runtime/packages/protocol/review.mjs'
import * as sdk from '../dist/runtime/packages/session/environment.mjs'
import { createAppServer } from '../dist/runtime/packages/session/app.mjs'
import { buildDiskPlan } from '../packaging/review-disk.mjs'
import type { GuestRequest } from '../packages/session/src/types.ts'
import type { ReviewDisk } from '../packages/session/src/guest.ts'

const {
  createEnvironment,
  loadReview,
  readReviewMetadata,
  filePatch,
  prepareRuntime,
  runtimeTarget,
  inspectArtifact,
} = sdk as typeof import('../packages/session/src/environment.ts')
const encoder = new TextEncoder()
const original = 'first\nsecond\n'
const files = [
  { path: 'dist/index.html', bytes: encoder.encode('<h1>Hi</h1>') },
  { path: 'server/test.txt', bytes: encoder.encode(original) },
]
const service = {
  argv: ['/usr/local/bin/node', 'index.js'],
  port: 3000,
  paths: ['/api'],
}
const bytes = encodeReview(
  {
    version: 1,
    runtime: 'node',
    services: {
      main: service,
      notes: { ...service, port: 3001, paths: ['/api/notes'] },
    },
    preview: { service: 'main' },
    editable: ['test.txt'],
  },
  files,
)
const sha256 = hash('sha256', bytes)
const disk = buildDiskPlan(new Uint8Array(4096), '/base.erofs') as ReviewDisk
const options = { artifact: { bytes, sha256 }, disk }

function mock(t: TestContext, stall = false) {
  const replies: { restart?: unknown; unavailable?: unknown } = {}
  let latest: Worker
  let boots = 0,
    stops = 0
  const calls: string[] = []
  const devices: boolean[] = []
  const routes: { host: string; path: string; expiresAt: number }[] = []
  class Worker {
    onmessage!: (event: { data: unknown }) => void
    onerror!: (event: { message: string }) => void
    servers: ReturnType<typeof createAppServer>[] = []
    ports: MessagePort[] = []
    value = original
    constructor() {
      latest = this
      boots++
    }
    postMessage(
      data: GuestRequest | { method: 'prepareRuntime'; payload: unknown },
      transfer: Transferable[] = [],
    ) {
      const call = structuredClone(data, { transfer })
      calls.push(call.method)
      let value: unknown
      switch (call.method) {
        case 'prepareRuntime': {
          assert(!JSON.stringify(call.payload).includes('artifact'))
          this.onmessage({ data: { reviewStep: 'preload' } })
          this.onmessage({ data: { prepared: true } })
          return
        }
        case 'boot': {
          devices.push(call.payload.review?.egress === true)
          this.onmessage({ data: { reviewStep: 'kernel' } })
          this.onmessage({ data: { reviewStep: 'services' } })
          this.value = new TextDecoder().decode(
            call.payload.review?.changes?.[0]?.bytes ?? files[1]!.bytes,
          )
          if (stall) return
          break
        }
        case 'reviewEgress': {
          const { channel, ...target } = call.payload
          assert.ok(channel instanceof MessagePort)
          routes.push(target)
          this.ports.push(channel)
          break
        }
        case 'reviewServe': {
          const { service, channel } = call.payload
          const server = createAppServer(
            async (path: string) => new Response(service + path),
          )
          this.servers.push(server)
          this.ports.push(channel)
          server.serve(channel)
          break
        }
        case 'reviewListPorts':
          value = [3000, 3001, 7777]
          break
        case 'reviewServePort': {
          const { channel, port } = call.payload
          const server = createAppServer(
            async (path: string) => new Response(port + path),
          )
          this.servers.push(server)
          this.ports.push(channel)
          server.serve(channel)
          break
        }
        case 'reviewSocket': {
          const { service, channel } = call.payload
          this.ports.push(channel)
          channel.postMessage({ service })
          break
        }
        case 'reviewWrite':
          this.value = new TextDecoder().decode(call.payload.bytes)
          break
        case 'reviewFiles':
          value = [{ path: 'test.txt', bytes: encoder.encode(this.value) }]
          break
        case 'reviewReset':
          this.onmessage({ data: { reviewStep: 'restore' } })
          this.value = original
          break
        case 'reviewUnavailable':
          value = Object.hasOwn(replies, 'unavailable')
            ? replies.unavailable
            : []
          break
        case 'reviewRestart':
          value = replies.restart
          break
      }
      queueMicrotask(() =>
        this.onmessage({ data: { request: call.request, value } }),
      )
    }
    terminate() {
      for (const server of this.servers) server.cancelAll()
      for (const port of this.ports) port.close()
      stops++
    }
  }
  for (const [name, value] of Object.entries({
    Worker,
    location: { origin: 'https://potty.invalid' },
  })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() =>
      before
        ? Object.defineProperty(globalThis, name, before)
        : Reflect.deleteProperty(globalThis, name),
    )
  }
  return {
    calls,
    replies,
    crash: () => latest.onerror({ message: 'Lost Linux' }),
    devices,
    routes,
    get boots() {
      return boots
    },
    get stops() {
      return stops
    },
  }
}
const request = (path: string) => new Request('http://localhost' + path)

test('publication metadata is bound to the link and downloadable bytes with no automatic launch', async (t) => {
  const lab = mock(t)
  const metadata = {
    version: 1,
    repository: 'test/project',
    pr: 7,
    sha: 'a'.repeat(40),
    digest: sha256,
    bytes: bytes.length,
    expiresAt: Date.now() + 60000,
    visibility: 'private',
  }
  const text = JSON.stringify(metadata)
  const id = hash('sha256', text)
  let tamper = false
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async (url: string, init: RequestInit) => {
      assert.equal(init.redirect, 'error')
      assert.equal(init.mode, 'same-origin')
      assert.equal(init.cache, 'no-store')
      assert.equal(init.credentials, 'same-origin')
      if (url.endsWith('.json')) return new Response(text)
      return new Response(tamper ? new Uint8Array(bytes.length) : bytes)
    },
  )
  assert.deepEqual(await readReviewMetadata(id), metadata)
  assert.equal(fetch.mock.callCount(), 1)
  await assert.rejects(readReviewMetadata('../other'))
  await assert.rejects(readReviewMetadata('f'.repeat(64)), /digest/)
  const review = await loadReview(id)
  assert.deepEqual(review.metadata, metadata)
  assert.deepEqual(review.artifact.bytes, bytes)
  const before = fetch.mock.callCount()
  assert.deepEqual(
    await loadReview(id, undefined, { publicLayers: true }),
    review,
  )
  assert.equal(fetch.mock.callCount(), before + 2)
  tamper = true
  await assert.rejects(loadReview(id), /digest/)
  assert.equal(lab.boots, 0)
  for (const [status, message] of [
    [503, /busy/],
    [404, /access and expiry/],
  ] as const) {
    fetch.mock.mockImplementation(async () => new Response(null, { status }))
    await assert.rejects(readReviewMetadata(id), message)
  }
})

test('public layers are opt-in and an unreachable index still allows a verified full load', async (t) => {
  const body = encodeReview(
    { argv: service.argv, port: 3000, backend: ['/api'] },
    [...files, { path: 'server/vendor.js', bytes: new Uint8Array(5000) }],
  )
  const metadata = JSON.stringify({
    version: 1,
    repository: 'test/project',
    pr: 7,
    sha: 'a'.repeat(40),
    digest: hash('sha256', body),
    bytes: body.length,
    expiresAt: Date.now() + 60000,
    visibility: 'public',
  })
  const id = hash('sha256', metadata)
  const seen: string[] = []
  const before = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  Object.defineProperty(globalThis, 'caches', {
    value: { open: async () => ({}) },
    configurable: true,
  })
  t.after(() => {
    if (before) Object.defineProperty(globalThis, 'caches', before)
    else Reflect.deleteProperty(globalThis, 'caches')
  })
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const suffix = url.split('.').at(-1)!
    seen.push(suffix)
    if (suffix === 'layers') {
      assert.equal(init.credentials, 'omit')
      return new Response(null, { status: 404 })
    }
    return new Response(suffix === 'json' ? metadata : body)
  })
  await loadReview(id)
  assert.deepEqual(seen, ['json', 'bin'])
  const result = await loadReview(id, undefined, { publicLayers: true })
  assert.deepEqual(result.artifact.bytes, body)
  assert.deepEqual(seen, ['json', 'bin', 'json', 'layers', 'bin'])
})

test('inert SDK serves an isolated, named backend with independent file forks', async (t) => {
  const lab = mock(t)
  const env = createEnvironment(options)
  const states: string[] = []
  env.onState((state) => states.push(state))
  assert.equal(env.state, 'idle')
  assert.equal(lab.boots, 0)
  await Promise.all([env.start(), env.start()])
  t.after(() => env.dispose())
  assert.equal(lab.boots, 1)
  assert.equal(await (await env.fetch(request('/'))).text(), '<h1>Hi</h1>')
  assert.equal(
    await (await env.fetch(request('/api/notes?q=1'))).text(),
    'notes/api/notes?q=1',
  )
  assert.equal(
    await (await env.fetch(request('/api/notest'))).text(),
    'main/api/notest',
  )
  assert.equal(await (await env.fetch(request('/'), 'notes')).text(), 'notes/')
  await assert.rejects(env.fetch(request('/'), 'missing'))
  const first = env.signal
  await env.write('test.txt', encoder.encode('edited\n'))
  assert.match(await env.patch(), /\+edited\n/)
  const copy = await env.fork()
  t.after(() => copy.dispose())
  assert.equal(lab.boots, 2)
  await env.reset()
  assert.equal(first.aborted, true)
  assert.equal(await env.patch(), '')
  assert.match(await copy.patch(), /\+edited\n/)
  await Promise.all([copy.dispose(), copy.dispose()])
  await env.dispose()
  assert.equal(lab.stops, 2)
  assert.deepEqual(states, [
    'starting',
    'ready',
    'resetting',
    'ready',
    'disposed',
  ])
  await assert.rejects(env.fetch(request('/')))
})

test('a granted route is bounded, visible and revoked before reset callbacks', async (t) => {
  mock(t)
  const env = createEnvironment(options)
  await env.start()
  t.after(() => env.dispose())
  const expired = Date.now() - 1
  const serve = async () => new Response('proxy')
  assert.throws(() => env.connect('main', serve, { expiresAt: expired }))
  assert.throws(() =>
    env.connect('unknown', serve, { expiresAt: Date.now() + 10000 }),
  )
  const grant = env.connect('main', serve, { expiresAt: Date.now() + 10000 })
  const get = async () => (await env.fetch(request('/api'))).text()
  assert.equal(await get(), 'proxy')
  assert.equal(
    await (await env.fetchGuest(request('/api'), 'main')).text(),
    'main/api',
  )
  await assert.rejects(
    env.fetchGuest(new Request('https://outside.invalid/'), 'main'),
  )
  await assert.rejects(env.fetchGuest(request('/api'), 'missing'))
  assert.equal(
    (await env.fetch(new Request('http://localhost/api', { method: 'POST' })))
      .status,
    403,
  )
  grant.close()
  assert.equal(await get(), 'main/api')
  assert.equal(grant.signal.aborted, true)
  const second = env.connect('main', serve, { expiresAt: Date.now() + 10000 })
  let revoked = false
  env.onState((state) => {
    if (state === 'resetting') revoked = second.signal.aborted
  })
  await env.reset()
  assert(revoked)
  assert.equal(await get(), 'main/api')
})

test('a failed readiness check keeps files and other services, closes every grant and permits repair', async (t) => {
  const lab = mock(t)
  const env = createEnvironment(options)
  t.after(() => env.dispose())
  await env.start()
  await env.write('test.txt', encoder.encode('broken'))
  const generation = env.signal
  const offer = () =>
    env.connect('main', async () => new Response('private'), {
      expiresAt: Date.now() + 10000,
    })
  const access = offer()
  const oldApp = env.application('notes')
  lab.replies.restart = 'unavailable'
  await assert.rejects(env.restart('main'), /main.*readiness/)
  assert.equal(env.state, 'ready')
  assert.equal(env.signal.aborted, false)
  assert.ok(
    generation.aborted && access.signal.aborted && oldApp.signal.aborted,
  )
  assert.equal(lab.boots, 1)
  assert.deepEqual(env.unavailableServices(), ['main'])
  env.unavailableServices().pop()
  assert.equal((await env.fetch(request('/api'))).status, 503)
  assert.equal((await env.fetchGuest(request('/'), 'main')).status, 503)
  assert.equal(
    await (await env.fetch(request('/api/notes'))).text(),
    'notes/api/notes',
  )
  assert.throws(() => env.application('main'), /unavailable/)
  assert.throws(offer, /unavailable/)
  assert.match(await env.patch(), /broken/)
  await env.write('test.txt', encoder.encode('fixed'))
  lab.replies.restart = undefined
  await env.restart('main')
  assert.deepEqual(env.unavailableServices(), [])
  assert.equal(await (await env.fetch(request('/api'))).text(), 'main/api')
  assert.match(await env.patch(), /fixed/)
  assert.equal(lab.boots, 1)
  lab.replies.restart = 'unavailable'
  await assert.rejects(env.restart('main'))
  await assert.rejects(env.restart('notes'))
  assert.deepEqual(env.unavailableServices(), ['main', 'notes'])
  await env.reset()
  assert.deepEqual(env.unavailableServices(), [])
  assert.equal(await env.patch(), '')
})

test('a worker crash revokes a live grant even when there are no outstanding calls', async (t) => {
  const lab = mock(t)
  const env = createEnvironment(options)
  const states: string[] = []
  env.onState((state) => states.push(state))
  await env.start()
  const signal = env.signal
  const link = env.connect('main', async () => new Response('secret'), {
    expiresAt: Date.now() + 10000,
  })
  const seen: boolean[] = []
  link.signal.addEventListener('abort', () => seen.push(signal.aborted))
  lab.crash()
  lab.crash()
  assert.equal(signal.aborted, true)
  assert.deepEqual(seen, [true])
  assert.equal(env.state, 'failed')
  assert.equal(lab.stops, 1)
  await assert.rejects(env.fetch(request('/api')))
  await env.dispose()
  assert.deepEqual(states, ['starting', 'ready', 'failed', 'disposed'])
})

test('unexpected restart replies fail closed instead of reattaching a damaged guest', async (t) => {
  const lab = mock(t)
  const env = createEnvironment(options)
  t.after(() => env.dispose())
  await env.start()
  lab.replies.restart = { unavailable: true }
  await assert.rejects(env.restart('main'), /Invalid worker/)
  assert.equal(env.state, 'failed')
  assert.ok(env.signal.aborted)
  await assert.rejects(env.files())
})

test('an application export serves static files plus exactly one direct backend', async (t) => {
  mock(t)
  const env = createEnvironment(options)
  await env.start()
  t.after(() => env.dispose())
  env.connect('main', async () => new Response('private response'), {
    expiresAt: Date.now() + 10000,
  })
  const app = env.application('main')
  assert.equal(await (await app.fetch(request('/'))).text(), '<h1>Hi</h1>')
  assert.equal(await (await app.fetch(request('/api'))).text(), 'main/api')
  assert.equal((await app.fetch(request('/api/notes'))).status, 403)
  await assert.rejects(app.fetch(new Request('https://outside.invalid/')))
  assert.throws(() => env.application('other'))
  await env.reset()
  assert.ok(app.signal.aborted)
  await assert.rejects(app.fetch(request('/api')))
})

test(
  'revocation detaches a stalled provider and cancels any late body',
  { timeout: 3000 },
  async (t) => {
    mock(t)
    const env = createEnvironment(options)
    await env.start()
    t.after(() => env.dispose())
    const pending = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    const cancelled = Promise.withResolvers<void>()
    const link = env.connect(
      'main',
      async (request) => {
        assert.equal(request.headers.has('authorization'), false)
        started.resolve()
        return pending.promise
      },
      { expiresAt: Date.now() + 10000 },
    )
    const first = request('/api')
    first.headers.set('authorization', 'do not forward')
    const call = env.fetch(first)
    await started.promise
    link.close()
    await assert.rejects(call, { name: 'AbortError' })
    pending.resolve(
      new Response(new ReadableStream({ cancel: () => cancelled.resolve() })),
    )
    await cancelled.promise
    assert.equal(await (await env.fetch(request('/api'))).text(), 'main/api')
  },
)

test('guest WebSockets require a declared local route with no external grant', async (t) => {
  const lab = mock(t)
  const env = createEnvironment(options)
  await env.start()
  t.after(() => env.dispose())
  const offer = (path: string, protocols: string[] = []) => {
    const { port1, port2 } = new MessageChannel()
    t.after(() => {
      port1.close()
      port2.close()
    })
    return env.webSocket(path, protocols, port1).then(
      () =>
        new Promise<unknown>((resolve) => {
          port2.onmessage = ({ data }) => resolve(data)
        }),
    )
  }
  for (const path of [
    '//host/x',
    '/static',
    '/api/../api',
    '/api\r\nx',
    '/api#hash',
  ])
    await assert.rejects(offer(path))
  await assert.rejects(offer('/api', ['x\r\n']))
  const link = env.connect('notes', async () => new Response('hello'), {
    expiresAt: Date.now() + 60000,
  })
  await assert.rejects(offer('/api/notes'))
  link.close()
  assert.deepEqual(await offer('/api/notes?token=1'), { service: 'notes' })
  assert.equal(
    lab.calls.filter((method) => method === 'reviewSocket').length,
    1,
  )
})

test('cancelled starts do not leave a worker or revive it on a later callback', async (t) => {
  const lab = mock(t, true)
  const env = createEnvironment(options)
  const starting = env.start()
  await new Promise((resolve) => setTimeout(resolve, 30))
  const stopped = assert.rejects(starting)
  await env.dispose()
  await stopped
  assert.equal(lab.stops, lab.boots)
  assert.equal(env.state, 'disposed')
  assert.throws(() =>
    createEnvironment({ ...options, network: 'host' } as never),
  )
})

test('a failed fork leaves nothing attached to its owner signal', async (t) => {
  const lab = mock(t)
  const env = createEnvironment({ ...options, startup: 'inspect' })
  t.after(() => env.dispose())
  await env.start()
  const owner = new AbortController()
  lab.replies.unavailable = ['other']
  await assert.rejects(env.fork({ signal: owner.signal }), /Unknown service/)
  assert.equal(getEventListeners(owner.signal, 'abort').length, 0)
  assert.equal(lab.stops, lab.boots - 1)
  assert.equal(env.state, 'ready')
})

test('plain text patches handle newlines, empty files and binary refusal', (t) => {
  const text = (s: string) => encoder.encode(s)
  assert.equal(filePatch('test.txt', text('abc'), text('abc')), '')
  assert.match(filePatch('test.txt', text('abc'), text('def')), /No newline/)
  assert.match(
    filePatch('test.txt', text(''), text('abc\n')),
    /@@ -0,0 \+1,1 @@/,
  )
  assert.throws(() => filePatch('a', text('\0'), text('x')))
  assert.throws(() => filePatch('../a', text(''), text('')))
  // A nested source checkout must not inherit a parent repository's path prefix.
  const cwd = mkdtempSync(join(tmpdir(), 'potty-patch-stats-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const result = spawnSync('git', ['apply', '--numstat'], {
    cwd,
    env: {
      HOME: cwd,
      PATH: process.env.PATH,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CEILING_DIRECTORIES: dirname(cwd),
    },
    input: filePatch('test.txt', text(original), text('x\n')),
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /test\.txt/)
})
test('guest egress requires opt-in and a matching single-use grant and never follows a fork', async (t) => {
  const lab = mock(t)
  const offer = (digest = sha256) => {
    const { port1, port2 } = new MessageChannel()
    const life = new AbortController()
    const grant = {
      host: 'reader.egress.invalid',
      path: '/public',
      sha256: digest,
      expiresAt: Date.now() + 60000,
      signal: life.signal,
      take: t.mock.fn(() => port1),
      async close() {
        life.abort()
        port1.close()
        port2.close()
      },
    }
    t.after(() => grant.close())
    return grant
  }
  assert.throws(() =>
    createEnvironment({ ...options, egress: 'allow' } as never),
  )
  const env = createEnvironment({ ...options, egress: true })
  const early = offer()
  await assert.rejects(env.attachEgress(early))
  assert.ok(early.signal.aborted)
  await env.start()
  t.after(() => env.dispose())
  assert.equal(env.egress, true)
  const expired = offer()
  expired.expiresAt = Date.now() - 1
  const inactive = offer()
  await inactive.close()
  for (const bad of [offer('f'.repeat(64)), expired, inactive]) {
    await assert.rejects(env.attachEgress(bad))
    assert.ok(bad.signal.aborted)
    assert.equal(bad.take.mock.callCount(), 0)
  }
  const route = offer()
  await env.attachEgress(route)
  assert.equal(route.take.mock.callCount(), 1)
  assert.deepEqual(lab.routes, [
    { host: route.host, path: route.path, expiresAt: route.expiresAt },
  ])
  await assert.rejects(env.attachEgress(route))
  assert.equal(route.signal.aborted, false)
  const duplicate = offer()
  await assert.rejects(env.attachEgress(duplicate))
  assert.ok(duplicate.signal.aborted)
  const fork = await env.fork()
  t.after(() => fork.dispose())
  assert.deepEqual(lab.devices, [true, false])
  assert.equal(fork.egress, false)
  const second = offer()
  await assert.rejects(fork.attachEgress(second))
  assert.ok(second.signal.aborted)
  assert.equal(lab.routes.length, 1)
  let revokedBeforeCallback = false
  route.signal.addEventListener('abort', () => {
    try {
      env.connect('main', async () => new Response('stale'), {
        expiresAt: Date.now() + 10000,
      })
    } catch {
      revokedBeforeCallback = true
    }
  })
  const reset = env.reset()
  assert.ok(route.signal.aborted)
  assert.ok(revokedBeforeCallback)
  await reset
  assert.equal(env.egress, true)
  const next = offer()
  await env.attachEgress(next)
  await env.restart('main')
  assert.ok(next.signal.aborted)
  const last = offer()
  await env.attachEgress(last)
  await env.dispose()
  assert.ok(last.signal.aborted)
})
test('review progress is opt-in and typed, and listener failures do not change ownership', async (t) => {
  mock(t)
  const stages: string[] = []
  const env = createEnvironment({
    ...options,
    onProgress(step) {
      stages.push(step)
      if (step === 'services') throw Error('Host rendering failed')
    },
  })
  t.after(() => env.dispose())
  await env.start()
  assert.deepEqual(stages, ['kernel', 'services'])
  assert.equal(env.state, 'ready')
  const forkStages: string[] = []
  const other = await env.fork({
    onProgress(step) {
      forkStages.push(step)
    },
  })
  t.after(() => other.dispose())
  await env.reset()
  assert.deepEqual(stages, ['kernel', 'services', 'restore'])
  assert.deepEqual(forkStages, ['kernel', 'services'])
  assert.throws(() =>
    createEnvironment({ ...options, onProgress: true } as never),
  )
})
test('standby is transferred once, only after an artifact is verified for a matching offline service', async (t) => {
  const lab = mock(t)
  const bytes = encodeReview(
    {
      version: 1,
      runtime: 'node',
      services: { api: service },
      preview: { service: 'api' },
    },
    [
      files[0]!,
      { path: 'server/index.js', bytes: encoder.encode('hello') },
      files[1]!,
    ],
  )
  const artifact = { bytes, sha256: hash('sha256', bytes) }
  const steps: string[] = []
  const target = runtimeTarget(inspectArtifact(bytes))!
  const prepared = await prepareRuntime({
    target,
    disk,
    onProgress: (step) => steps.push(step),
  })
  t.after(() => prepared.dispose())
  assert.deepEqual(steps, ['preload'])
  assert.deepEqual(lab.calls, ['prepareRuntime'])
  const bad = createEnvironment({
    artifact: { bytes, sha256: 'a'.repeat(64) },
    disk,
    prepared,
  })
  await assert.rejects(bad.start(), /digest/)
  await bad.dispose()
  assert.equal(prepared.available, true)
  const wrong = createEnvironment({ ...options, prepared })
  await assert.rejects(wrong.start(), /prepared/i)
  await wrong.dispose()
  assert.throws(
    () => createEnvironment({ artifact, disk, prepared, egress: true }),
    /prepared/i,
  )
  assert.equal(prepared.available, true)
  const review = createEnvironment({ artifact, disk, prepared })
  await review.start()
  assert.equal(prepared.available, false)
  assert.equal(lab.boots, 1)
  assert.deepEqual(lab.calls, ['prepareRuntime', 'boot', 'reviewServe'])
  const other = createEnvironment({ artifact, disk, prepared })
  await assert.rejects(other.start(), /unavailable/)
  assert.equal(
    await (await review.fetch(request('/api/test'))).text(),
    'api/api/test',
  )
  await review.dispose()
  await other.dispose()
  assert.equal(lab.stops, 1)
})
test('temporary listener views never join route selection, other grants, or a new generation', async (t) => {
  const lab = mock(t)
  const env = createEnvironment(options)
  t.after(() => env.dispose())
  const expiresAt = Date.now() + 20000
  await assert.rejects(env.listPorts())
  await env.start()
  assert.deepEqual(await env.listPorts(), [3000, 3001, 7777])
  assert.deepEqual(env.services(), ['main', 'notes'])
  const controller = new AbortController()
  const scope = await env.openPort(7777, {
    expiresAt,
    signal: controller.signal,
  })
  assert.equal(scope.port, 7777)
  assert.equal(scope.expiresAt, expiresAt)
  assert.equal(
    await (await scope.fetch(request('/api/ping'))).text(),
    '7777/api/ping',
  )
  assert.equal(
    await (await env.fetch(request('/api/ping'))).text(),
    'main/api/ping',
  )
  await assert.rejects(scope.fetch(new Request('https://outside.invalid/')))
  await assert.rejects(
    scope.fetch(new Request('http://localhost/api', { method: 'PUT' })),
    /GET|HEAD/,
  )
  for (const port of [7777, 3000, 0, 65536, 2.1])
    await assert.rejects(env.openPort(port, { expiresAt }))
  await assert.rejects(env.openPort(6444, { expiresAt: Date.now() + 3000010 }))
  await assert.rejects(env.openPort(6444, { expiresAt: 0 }))
  await assert.rejects(
    env.openPort(6444, { expiresAt, signal: AbortSignal.abort() }),
  )
  assert.equal(lab.calls.filter((m) => m === 'reviewServePort').length, 1)
  controller.abort()
  assert.equal(scope.signal.aborted, true)
  await assert.rejects(scope.fetch(request('/api/ping')))
  scope.close()
  assert.equal(lab.calls.filter((m) => m === 'reviewReleasePort').length, 1)
  for (const action of ['restart', 'reset', 'dispose']) {
    const next = await env.openPort(7777, { expiresAt })
    if (action === 'restart') await env.restart('main')
    else if (action === 'reset') await env.reset()
    else await env.dispose()
    assert.equal(next.signal.aborted, true)
    await assert.rejects(next.fetch(request('/api/ping')))
  }
  assert.equal(lab.calls.filter((m) => m === 'reviewReleasePort').length, 4)
})
test('temporary listener requests recheck expiry when a browser suspends its timer', async (t) => {
  mock(t)
  const env = createEnvironment(options)
  t.after(() => env.dispose())
  await env.start()
  const grant = await env.openPort(7777, { expiresAt: Date.now() + 30000 })
  t.mock.method(Date, 'now', () => grant.expiresAt)
  await assert.rejects(grant.fetch(request('/')))
  assert(grant.signal.aborted)
})
test('inspection is explicit and attaches only available services through edits, forks and resets', async (t) => {
  const lab = mock(t)
  lab.replies.unavailable = ['main']
  const strict = createEnvironment(options)
  await strict.start()
  assert(!lab.calls.includes('reviewUnavailable'))
  await strict.dispose()
  assert.throws(() =>
    createEnvironment({ ...options, startup: 'ignore' as never }),
  )
  const env = createEnvironment({ ...options, startup: 'inspect' })
  t.after(() => env.dispose())
  await env.start()
  assert.equal(env.state, 'ready')
  assert.deepEqual(env.unavailableServices(), ['main'])
  assert.deepEqual(lab.calls.slice(-2), ['reviewUnavailable', 'reviewServe'])
  assert.equal((await env.fetch(request('/api'))).status, 503)
  assert.equal((await env.fetchGuest(request('/api'), 'main')).status, 503)
  assert.equal(
    await (await env.fetch(request('/api/notes'))).text(),
    'notes/api/notes',
  )
  assert.throws(() =>
    env.connect('main', async () => new Response('wrong'), {
      expiresAt: Date.now() + 10000,
    }),
  )
  await env.write('test.txt', encoder.encode('repair'))
  const fork = await env.fork()
  t.after(() => fork.dispose())
  assert.deepEqual(fork.unavailableServices(), ['main'])
  const before = env.signal
  await env.restart('main')
  assert(before.aborted)
  assert.deepEqual(env.unavailableServices(), [])
  assert.deepEqual(fork.unavailableServices(), ['main'])
  assert.equal(await (await env.fetch(request('/api'))).text(), 'main/api')
  await env.reset()
  assert.deepEqual(env.unavailableServices(), ['main'])
  assert.equal((await env.fetch(request('/api'))).status, 503)
  lab.replies.unavailable = []
  await env.reset()
  assert.deepEqual(env.unavailableServices(), [])
})

test('inspection refuses unknown, oversized, duplicate and malformed service reports', async (t) => {
  const lab = mock(t)
  for (const entry of [
    undefined,
    {},
    false,
    ['other'],
    ['main', 'main'],
    [null],
    ['/api'],
    ['a'.repeat(33)],
    ['constructor'],
    new Array(1),
    Array.from({ length: 9 }, (_, i) => 'n' + i),
  ]) {
    lab.replies.unavailable = entry
    const env = createEnvironment({ ...options, startup: 'inspect' })
    await assert.rejects(env.start())
    assert.equal(env.state, 'failed')
    await env.dispose()
    assert.equal(lab.boots, lab.stops)
  }
  assert(!lab.calls.includes('reviewServe'))
})
