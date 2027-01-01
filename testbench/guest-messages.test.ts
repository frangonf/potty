import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { getEventListeners } from 'node:events'
import { encodeReview } from '../dist/runtime/packages/protocol/review.mjs'
import * as runtime from '../dist/runtime/packages/session/guest.mjs'
import type {
  CommandEvent,
  GuestOptions,
  GuestWorkspace,
} from '../packages/session/src/guest.ts'
import type {
  Attachment,
  Event,
  Listener,
} from '../packages/session/src/index.ts'
import type { GuestRequest } from '../packages/session/src/types.ts'
import { assertNoDeadlines, settled } from './settled.ts'

const { createGuest, runGuestRecipe, createCommandShell } =
  runtime as typeof import('../packages/session/src/guest.ts')
const origin = 'https://guest.test'
const app = {
  url: '/app.tgz',
  sha256: '1'.repeat(64),
  argv: ['/app'],
  port: 8080,
}
const deviceLogin = {
  deviceLogin: true,
  managementURL: 'https://management.test',
} as const
const challenge = {
  url: 'https://login.test/',
  code: 'EXAMPLE',
  expiresIn: 120,
}

function bridge(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const calls: GuestRequest[] = []
  let current: Worker
  let stopped = 0
  class Worker {
    onmessage!: (message: { data: unknown }) => void
    onmessageerror!: () => void
    onerror!: (event: { message: string }) => void
    constructor(url: URL, options: WorkerOptions) {
      assert.equal(url.href, origin + '/potty/worker.mjs')
      assert.equal(options.type, 'module')
      current = this
    }
    postMessage(call: GuestRequest, transfer: Transferable[] = []) {
      calls.push(structuredClone(call, { transfer }))
    }
    terminate() {
      stopped++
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
  function next<M extends GuestRequest['method']>(method: M) {
    const call = calls.shift()
    assert.equal(call?.method, method)
    return call as Extract<GuestRequest, { method: M }>
  }
  const emit = (data: unknown) => current.onmessage({ data })
  function reply({ request }: GuestRequest, value?: unknown) {
    emit({ request, value })
  }
  async function boot(options?: GuestOptions, id?: string) {
    const starting = createGuest(options)
    reply(next('boot'), id)
    return settled(starting)
  }
  async function open(guest: GuestWorkspace, receive: Listener) {
    const opening = guest.create(receive)
    const call = next('open')
    emit({
      key: call.key,
      event: {
        type: 'ready',
        name: 'Test',
        pid: 1,
        sessionId: crypto.randomUUID(),
        readOnly: false,
      },
    })
    reply(call, 'viewer')
    return { lease: await settled(opening), key: call.key }
  }
  async function close(guest: GuestWorkspace) {
    const closing = guest.dispose()
    await setImmediate()
    if (!stopped) reply(next('dispose'))
    await settled(closing)
    assert.equal(stopped, 1)
    assertNoDeadlines(t)
  }
  return {
    calls,
    next,
    emit,
    reply,
    boot,
    open,
    close,
    get worker() {
      return current
    },
    get stopped() {
      return stopped
    },
  }
}

for (const throws of [false, true])
  test(
    'a worker crash revokes all viewers before notifying a ' +
      (throws ? 'throwing' : 'reentrant') +
      ' listener',
    async (t) => {
      const b = bridge(t)
      const guest = await b.boot()
      const seen: Event[] = []
      const observed: boolean[] = []
      guest.stopped.addEventListener('abort', () =>
        observed.push(guest.stopped.aborted),
      )
      let other: Attachment
      let accepted: boolean | undefined
      await b.open(guest, (event) => {
        if (event.type === 'error') {
          observed.push(guest.stopped.aborted)
          accepted = other.send({ type: 'input', text: 'too late' })
          if (throws) throw Error('listener failed')
        }
      })
      other = (await b.open(guest, (event) => seen.push(event))).lease
      const pending = assert.rejects(guest.list(), /worker stopped/)
      const list = b.next('list')
      assert.doesNotThrow(() => b.worker.onerror({ message: 'worker stopped' }))
      await settled(pending)
      assert.deepEqual(observed, [true, true])
      assert.equal(accepted, false)
      assert.equal(other.send({ type: 'kill' }), false)
      assert.deepEqual(seen.slice(1), [
        { type: 'error', message: 'worker stopped' },
      ])
      b.reply(list, { project: 'fixture', mode: 'guest', sessions: [] })
      await settled(assert.rejects(guest.list(), /worker stopped/))
      await b.close(guest)
    },
  )

test('device login cannot prompt again from a queued message after disposal', async (t) => {
  const b = bridge(t)
  const received: unknown[] = []
  const starting = createGuest({
    netbird: deviceLogin,
    onNetbirdAuth: (auth) => received.push(auth),
  })
  b.emit({ auth: challenge })
  b.reply(b.next('boot'))
  const guest = await settled(starting)
  assert.deepEqual(received, [challenge])
  await b.close(guest)
  b.emit({ auth: challenge })
  assert.deepEqual(received, [challenge])
})

for (const [kind, options, timeout] of [
  ['ordinary', {}, 60000],
  ['app', { app }, 180000],
  [
    'tool',
    { tools: [{ name: 'fixture', url: '/fixture', sha256: app.sha256 }] },
    180000,
  ],
  ['device login', { netbird: deviceLogin, onNetbirdAuth: () => {} }, 660000],
] satisfies [string, GuestOptions, number][]) {
  test(kind + ' startup shuts down once at its deadline', async (t) => {
    const b = bridge(t)
    const starting = createGuest(options)
    const boot = b.next('boot')
    t.mock.timers.tick(timeout - 1)
    assert.equal(b.stopped, 0)
    t.mock.timers.tick(1)
    await settled(assert.rejects(starting, /Guest startup timed out/))
    b.reply(boot)
    assert.equal(b.stopped, 1)
  })
}

test('cancellation before or during startup leaves no usable worker', async (t) => {
  const b = bridge(t)
  await settled(
    assert.rejects(createGuest({ signal: AbortSignal.abort() }), {
      name: 'AbortError',
    }),
  )
  assert.equal(b.worker, undefined)
  const controller = new AbortController()
  const starting = createGuest({ signal: controller.signal })
  const call = b.next('boot')
  controller.abort()
  await settled(assert.rejects(starting, /Guest startup cancelled/))
  b.reply(call)
  assert.equal(b.stopped, 1)
  assertNoDeadlines(t)
})

for (const end of ['completion', 'cancellation', 'timeout']) {
  test('a one-shot recipe releases its worker on ' + end, async (t) => {
    const b = bridge(t)
    const controller = new AbortController()
    const files = [{ path: 'input.txt', bytes: Uint8Array.of(120, 10) }]
    const run = runGuestRecipe('sort', files, { signal: controller.signal })
    const call = b.next('recipe')
    assert.deepEqual(call.payload, {
      recipe: 'sort',
      files,
      assets: origin + '/potty/',
    })
    if (end === 'completion') {
      const result = { exitCode: 0, stdout: files[0]!.bytes }
      b.reply(call, result)
      assert.deepEqual(await settled(run), result)
    } else {
      if (end === 'cancellation') controller.abort()
      else t.mock.timers.tick(60000)
      await settled(
        assert.rejects(
          run,
          end === 'cancellation'
            ? /Guest recipe cancelled/
            : /Guest recipe timed out/,
        ),
      )
    }
    assert.equal(b.stopped, 1)
    assertNoDeadlines(t)
  })
}

for (const [kind, data] of Object.entries({
  envelope: null,
  request: { request: 0.5 },
  error: { request: 1, error: false },
  viewer: { key: 0.5, event: { type: 'notice', message: 'test' } },
  event: { key: 1, event: { type: 'snapshot' } },
  auth: { auth: challenge },
})) {
  test('invalid ' + kind + ' message rejects outstanding work', async (t) => {
    const b = bridge(t)
    const guest = await b.boot()
    const pending = guest.list()
    b.emit(data)
    await settled(assert.rejects(pending, /Invalid worker message/))
    await b.close(guest)
  })
}

for (const [kind, error] of [
  ['load', /Could not load Potty worker/],
  ['message', /Invalid worker message/],
] as const)
  test('a worker ' + kind + ' error rejects startup once', async (t) => {
    const b = bridge(t)
    const starting = createGuest()
    if (kind === 'load') b.worker.onerror({ message: '' })
    else b.worker.onmessageerror()
    b.worker.onerror({ message: 'late' })
    await settled(assert.rejects(starting, error))
    assert.equal(b.stopped, 1)
  })

test('acknowledge a failed render, then stop queued writes when the viewer errors', async (t) => {
  const b = bridge(t)
  const guest = await b.boot()
  const seen: string[] = []
  const { lease, key } = await b.open(guest, (event) => {
    seen.push(event.type)
    if (event.type === 'snapshot') throw Error('render failed')
  })
  const snapshot = {
    cols: 8,
    rows: 4,
    cursorRow: 0,
    cursorCol: 0,
    cursorVisible: false,
    isAltScreen: false,
    cells: [],
    visibleLines: [],
  }
  assert.throws(
    () =>
      b.emit({
        key,
        event: {
          type: 'snapshot',
          snapshot,
          sessionId: lease.sessionId,
          sequence: 1,
        },
      }),
    /render failed/,
  )
  assert.deepEqual(b.next('ack'), { key, method: 'ack' })
  assert.ok(lease.send({ type: 'input', text: 'started' }))
  assert.ok(lease.send({ type: 'input', text: 'queued' }))
  const first = b.next('send')
  b.emit({ key, event: { type: 'error', message: 'session ended' } })
  b.emit({ key, event: { type: 'notice', message: 'late' } })
  b.reply(first)
  await setImmediate()
  assert.deepEqual(b.calls, [])
  assert.deepEqual(seen, ['ready', 'snapshot', 'error'])
  assert.equal(lease.send({ type: 'kill' }), false)
  await b.close(guest)
})

test('a failed post releases its slot and duplicate replies cannot satisfy a later request', async (t) => {
  const b = bridge(t)
  const signal = new AbortController()
  const guest = await b.boot({ signal: signal.signal })
  signal.abort()
  assert.equal(b.stopped, 0)
  for (const name of ['app', 'iroh', 'readWorkFiles', 'netbirdStatus'] as const)
    assert.equal(guest[name], undefined)
  t.mock.method(
    b.worker,
    'postMessage',
    () => {
      throw Error('post failed')
    },
    { times: 1 },
  )
  await settled(assert.rejects(guest.list(), /post failed/))
  const reads = Promise.all(Array.from({ length: 256 }, () => guest.list()))
  const list = { project: 'fixture', mode: 'guest', sessions: [] }
  for (let i = 0; i < 256; i++) {
    const call = b.next('list')
    b.reply(call, list)
    b.reply(call, null)
  }
  assert.equal((await settled(reads)).length, 256)
  await b.close(guest)
})

test('a failed open cannot receive late events or stop later operations', async (t) => {
  const b = bridge(t)
  const guest = await b.boot()
  const seen: Event[] = []
  const opening = guest.create((event) => seen.push(event))
  const { request, key } = b.next('open')
  b.emit({ request, error: 'session busy' })
  await settled(assert.rejects(opening, /session busy/))
  b.emit({ key, event: { type: 'notice', message: 'late' } })
  assert.deepEqual(seen, [])
  const limit = guest.setSessionLimit(2)
  const change = b.next('setSessionLimit')
  assert.equal(change.payload, 2)
  b.reply(change, 2)
  assert.equal(await settled(limit), 2)
  await b.close(guest)
})

test('file replies must match the original ordered paths despite later caller edits', async (t) => {
  const b = bridge(t)
  const guest = await b.boot({ workFiles: [] })
  const read = guest.readWorkFiles!
  await settled(assert.rejects(read(['../outside']), /relative/))
  const paths = ['one', 'two']
  const files = paths.map((path, i) => ({ path, bytes: Uint8Array.of(i) }))
  const pending = read(paths)
  const call = b.next('readWorkFiles')
  paths.reverse()
  assert.deepEqual(call.payload, ['one', 'two'])
  b.reply(call, files)
  assert.deepEqual(await settled(pending), files)
  for (const invalid of [
    files.slice(0, 1),
    [files[0], { path: 'other', bytes: Uint8Array.of(3) }],
  ]) {
    const pending = read(['one', 'two'])
    b.reply(b.next('readWorkFiles'), invalid)
    await settled(assert.rejects(pending, /Unexpected guest file reply/))
  }
  await b.close(guest)
})

test('a preview transfers a live message port and waits for reset confirmation', async (t) => {
  const b = bridge(t)
  const guest = await b.boot({ app })
  const pair = new MessageChannel()
  t.after(() => {
    pair.port1.close()
    pair.port2.close()
  })
  const serving = guest.app!.serve(pair.port1)
  const call = b.next('serveApp')
  assert.ok(call.payload instanceof MessagePort)
  t.after(() => call.payload.close())
  const received = Promise.withResolvers<unknown>()
  pair.port2.onmessage = (event) => received.resolve(event.data)
  call.payload.postMessage('preview')
  // MessagePort delivery, unlike the worker promises, needs an event turn.
  await setImmediate()
  assert.equal(await settled(received.promise), 'preview')
  b.reply(call)
  await settled(serving)
  const reset = guest.app!.reset()
  b.emit({ request: b.next('resetApp').request, error: 'reset failed' })
  await settled(assert.rejects(reset, /reset failed/))
  await b.close(guest)
})

const iroh = { mode: 'dial', relay: 'https://relay.test', port: 8080 } as const
const local = 'ab'.repeat(32)
for (const configured of [false, true])
  test(
    'a ' +
      (configured ? 'missing' : 'surprise') +
      ' Iroh identity rejects startup',
    async (t) => {
      const b = bridge(t)
      await assert.rejects(
        b.boot(configured ? { iroh } : {}, configured ? undefined : local),
        /Unexpected Iroh boot reply/,
      )
      assert.equal(b.stopped, 1)
    },
  )

test('pairing forwards the chosen peer and preserves the local Iroh identity', async (t) => {
  const b = bridge(t)
  const guest = await b.boot({ iroh }, local)
  const peer = 'cd'.repeat(32)
  assert.equal(guest.iroh!.id, local)
  const paired = guest.iroh!.pair(peer)
  const call = b.next('pairIroh')
  assert.equal(call.payload, peer)
  b.reply(call)
  await settled(paired)
  await b.close(guest)
})

test('device login requires a prompt handler before starting a worker', async (t) => {
  const b = bridge(t)
  await settled(
    assert.rejects(
      createGuest({ netbird: deviceLogin }),
      /requires onNetbirdAuth/,
    ),
  )
  assert.equal(b.worker, undefined)
})

for (const invalid of [true, false])
  test(
    'device login stops on ' +
      (invalid ? 'an invalid challenge' : 'a failed prompt'),
    async (t) => {
      const b = bridge(t)
      let prompts = 0
      const startup = createGuest({
        netbird: deviceLogin,
        onNetbirdAuth() {
          prompts++
          throw Error('dismissed')
        },
      })
      b.emit({ auth: invalid ? {} : challenge })
      await settled(
        assert.rejects(
          startup,
          invalid ? /Invalid worker message/ : /Device login cancelled/,
        ),
      )
      assert.equal(prompts, invalid ? 0 : 1)
      assert.equal(b.stopped, 1)
    },
  )

test('NetBird observers share one watch and unsubscribe independently', async (t) => {
  const b = bridge(t)
  const guest = await b.boot({ netbird: deviceLogin, onNetbirdAuth() {} })
  const status = {
    ip: '100.64.0.1',
    name: 'test',
    management: true,
    signal: true,
    synced: true,
    peers: 0,
    connected: 0,
    ping: null,
  }
  const seen: unknown[] = []
  const subscribe = guest.onNetbirdStatus!
  let firstUpdates = 0
  const off = subscribe(() => {
    firstUpdates++
    throw Error('listener failed')
  })
  const watch = b.next('observeNetbird')
  assert.equal(watch.payload, true)
  b.reply(watch)
  const last = subscribe((value) => seen.push(value))
  assert.deepEqual(b.calls, [])
  b.emit({ networkStatus: status })
  off()
  off()
  assert.deepEqual(b.calls, [])
  b.emit({ networkStatus: null })
  last()
  last()
  const stop = b.next('observeNetbird')
  assert.equal(stop.payload, false)
  b.reply(stop)
  b.emit({ networkStatus: status })
  assert.equal(firstUpdates, 1)
  assert.deepEqual(seen, [status, null])
  const query = guest.netbirdStatus!()
  b.reply(b.next('netbirdStatus'), status)
  assert.deepEqual(await settled(query), status)
  for (const id of ['fixture', null]) {
    const selection = guest.selectNetbirdExit!(id)
    const call = b.next('selectNetbirdExit')
    assert.equal(call.payload, id)
    b.reply(call)
    await settled(selection)
  }
  await b.close(guest)
  assert.throws(() => subscribe(() => {}), /Guest closed/)
})

test('a guest outside review mode cannot inject review status events', async (t) => {
  const lab = bridge(t)
  const pending = createGuest()
  lab.next('boot')
  lab.emit({ reviewStep: 'services' })
  await assert.rejects(pending, /Invalid worker message/)
  assertNoDeadlines(t)
})
function reviewInput(standby = true): NonNullable<GuestOptions['review']> {
  const argv = ['/usr/local/bin/node', 'index.js']
  if (!standby) argv.push('--extra')
  const bytes = encodeReview(
    {
      version: 1,
      runtime: 'node',
      services: {
        api: { argv, port: 3000, paths: ['/api'] },
        vite: { argv, port: 5173, paths: ['/'] },
      },
      preview: { service: 'api' },
      development: 'vite',
    },
    [
      { path: 'dist/index.html', bytes: Uint8Array.of(1) },
      { path: 'server/index.js', bytes: Uint8Array.of(2) },
    ],
  )
  return {
    bytes,
    sha256: app.sha256,
    mode: 'review',
    disk: {
      url: '/base.erofs',
      bytes: 4096,
      sha256: app.sha256,
      ranges: [[4096, app.sha256]],
      prefetch: [],
    },
  }
}
test('review-only progress rejects unexpected stages, replies disguised as progress and non-review hosts', async (t) => {
  const b = bridge(t)
  const review = reviewInput()
  for (const options of [
    { onReviewProgress: () => {} },
    { review, onReviewProgress: 1 as never },
  ]) {
    await settled(
      assert.rejects(createGuest(options), /Expected review progress callback/),
    )
    assert.deepEqual(b.calls, [])
  }
  for (const [options, stage] of [
    [{}, { reviewStep: 'kernel' }],
    [{ review }, { reviewStep: 'kernel', request: 1 }],
    [{ review }, { reviewStep: 'external' }],
  ] as const) {
    const pending = createGuest(options)
    b.next('boot')
    b.emit(stage)
    await settled(assert.rejects(pending, /Invalid worker message/))
  }
  assert.equal(b.stopped, 3)
  assertNoDeadlines(t)
})

test('incompatible modes never claim a prepared runtime or launch a worker', async (t) => {
  const b = bridge(t)
  const prepared = {
    available: true,
    expiresAt: Date.now() + 10000,
    dispose() {},
  }
  const review = reviewInput()
  for (const options of [
    { prepared },
    { prepared, review: { ...review, egress: true } },
  ])
    await settled(
      assert.rejects(createGuest(options), /needs an offline review/),
    )
  for (const input of [
    reviewInput(false),
    // A normal single-service review has no matching Vite launcher.
    { ...review, mode: 'development' as const },
  ])
    await settled(
      assert.rejects(
        createGuest({ prepared, review: input }),
        /Unsupported prepared runtime/,
      ),
    )
  await settled(
    assert.rejects(
      createGuest({ prepared, review }),
      /Prepared runtime unavailable/,
    ),
  )
  assert.deepEqual(b.calls, [])
})

test('review messages carry only the approved service, private file copy and transferable endpoint', async (t) => {
  const b = bridge(t)
  const steps: string[] = []
  const guest = await b.boot({
    review: reviewInput(),
    onReviewProgress(step) {
      steps.push(step)
      throw Error('subscriber')
    },
  })
  b.emit({ reviewStep: 'kernel' })
  b.emit({ reviewStep: 'snapshot' })
  assert.deepEqual(steps, ['kernel', 'snapshot'])
  const api = guest.review!
  assert.ok(api)
  const opened: MessagePort[] = []
  t.after(() => {
    for (const p of opened) p.close()
  })
  function send() {
    const pair = new MessageChannel()
    opened.push(pair.port1, pair.port2)
    return pair.port1
  }
  const time = Date.now() + 300000
  const unavailable = api.unavailableServices()
  b.reply(b.next('reviewUnavailable'), ['api'])
  assert.deepEqual(await settled(unavailable), ['api'])
  const get = api.listPorts()
  b.reply(b.next('reviewListPorts'), [8080])
  assert.deepEqual(await settled(get), [8080])
  const temporary = api.servePort(4, {
    port: 8080,
    expiresAt: time,
    channel: send(),
  })
  const bind = b.next('reviewServePort')
  assert.equal(bind.key, 4)
  assert.equal(bind.payload.port, 8080)
  assert.equal(bind.payload.expiresAt, time)
  assert.ok(bind.payload.channel instanceof MessagePort)
  opened.push(bind.payload.channel)
  b.reply(bind)
  await settled(temporary)
  const serve = api.serve('api', send())
  const endpoint = b.next('reviewServe')
  assert.equal(endpoint.payload.service, 'api')
  assert.ok(endpoint.payload.channel instanceof MessagePort)
  opened.push(endpoint.payload.channel)
  b.reply(endpoint)
  await settled(serve)
  const lease = api.attachEgress({
    host: 'feed.egress.invalid',
    path: '/feed',
    expiresAt: time,
    channel: send(),
  })
  const egress = b.next('reviewEgress')
  const { channel, ...route } = egress.payload
  assert.deepEqual(route, {
    host: 'feed.egress.invalid',
    path: '/feed',
    expiresAt: time,
  })
  assert.ok(channel instanceof MessagePort)
  opened.push(channel)
  b.reply(egress)
  await settled(lease)
  const file = { path: 'data', bytes: Uint8Array.of(4, 2) }
  assert.throws(() => api.write('../file', file.bytes))
  const write = api.write(file.path, file.bytes)
  const message = b.next('reviewWrite')
  assert.deepEqual(message.payload, file)
  b.reply(message)
  await settled(write)
  const files = api.files()
  b.reply(b.next('reviewFiles'), [file])
  assert.deepEqual(await settled(files), [file])
  const restart = api.restart('api')
  const service = b.next('reviewRestart')
  assert.equal(service.payload, 'api')
  b.reply(service)
  await settled(restart)
  const reset = api.reset()
  b.reply(b.next('reviewReset'))
  await settled(reset)
  await b.close(guest)
})
test('closing a socket or listener is possible even with 256 outstanding guest calls', async (t) => {
  const b = bridge(t)
  const guest = await b.boot({ review: reviewInput() })
  const api = guest.review!
  const pair = new MessageChannel()
  t.after(() => {
    pair.port1.close()
    pair.port2.close()
  })
  await settled(
    assert.rejects(
      api.webSocket('api', '/ws', [], pair.port1, AbortSignal.abort()),
      { name: 'AbortError' },
    ),
  )
  assert.deepEqual(b.calls, [])
  const owner = new AbortController()
  const pending = api.webSocket(
    'api',
    '/ws',
    ['events'],
    pair.port1,
    owner.signal,
  )
  const socket = b.next('reviewSocket')
  assert.equal(socket.key, 1)
  const { channel, ...settings } = socket.payload
  assert.deepEqual(settings, {
    service: 'api',
    path: '/ws',
    protocols: ['events'],
  })
  assert.ok(channel instanceof MessagePort)
  t.after(() => channel.close())
  assert.equal(getEventListeners(owner.signal, 'abort').length, 1)
  const queue = Promise.all(Array.from({ length: 255 }, () => api.listPorts()))
  await settled(assert.rejects(api.listPorts(), /queue full/))
  owner.abort()
  const release = api.releasePort(9)
  for (let i = 0; i < 255; i++) b.reply(b.next('reviewListPorts'), [])
  const close = b.next('reviewSocketClose')
  assert.equal(close.key, socket.key)
  b.reply(close)
  const unbind = b.next('reviewReleasePort')
  assert.equal(unbind.key, 9)
  b.reply(unbind)
  b.reply(socket)
  await settled(Promise.all([queue, release, pending]))
  const another = new MessageChannel()
  t.after(() => {
    another.port1.close()
    another.port2.close()
  })
  const complete = new AbortController()
  const normal = api.webSocket('vite', '/', [], another.port1, complete.signal)
  const second = b.next('reviewSocket')
  assert.equal(second.key, 2)
  second.payload.channel.close()
  b.reply(second)
  await settled(normal)
  assert.equal(getEventListeners(complete.signal, 'abort').length, 0)
  complete.abort()
  assert.deepEqual(b.calls, [])
  await b.close(guest)
})

async function openingCommandShell(t: TestContext, signal?: AbortSignal) {
  const b = bridge(t)
  const pending = createCommandShell({ signal })
  const boot = b.next('boot')
  assert.equal(boot.payload.commandShell, true)
  assert.equal(boot.payload.sessionLimit, 1)
  assert.deepEqual(boot.payload.workFiles, [])
  assert.equal(boot.payload.network, undefined)
  b.reply(boot)
  await setImmediate()
  const open = b.next('open')
  const ready = {
    type: 'ready',
    name: 'test',
    pid: 11,
    sessionId: crypto.randomUUID(),
    readOnly: false,
  }
  return { b, pending, open, ready }
}

async function commandFixture(t: TestContext, signal?: AbortSignal) {
  const { b, pending, open, ready } = await openingCommandShell(t, signal)
  const { sessionId } = ready
  const { key } = open
  b.emit({ key, event: ready })
  b.reply(open, 'controller')
  const shell = await settled(pending)
  const seen: CommandEvent[] = []
  shell.onCommand((event) => seen.push(event))
  async function close() {
    const closing = shell.dispose()
    assert.equal(shell.dispose(), closing)
    assert.equal(b.stopped, 1)
    await settled(closing)
    assert.equal(b.stopped, 1)
    assertNoDeadlines(t)
  }
  return Object.assign(b, { key, sessionId, shell, seen, close })
}
const report = {
  ordinal: 1,
  exitCode: 0,
  cwd: '/tmp',
  ambiguous: false,
  transcript: null,
}
const input = { type: 'input', text: 'key' } as const

test('command sessions reject additional capabilities before boot', async (t) => {
  const b = bridge(t)
  for (const key of [
    'network',
    'app',
    'netbird',
    'distro',
    'sessionLimit',
    'tools',
    'internet',
    'proxy',
    'iroh',
    'workFiles',
  ]) {
    await assert.rejects(createCommandShell({ [key]: true }), /offline/)
    assert.equal(b.calls.length, 0)
  }
})

test('aborting a pending command attachment stops the worker', async (t) => {
  const controller = new AbortController()
  const { b, pending } = await openingCommandShell(t, controller.signal)
  controller.abort()
  await settled(assert.rejects(pending, /Command shell startup cancelled/))
  assert.equal(b.stopped, 1)
  assertNoDeadlines(t)
})

for (const state of ['read-only', 'exited', 'cancelled'])
  test('command startup fails when the attachment is ' + state, async (t) => {
    const controller = new AbortController()
    const { b, open, pending, ready } = await openingCommandShell(
      t,
      controller.signal,
    )
    const { key } = open
    b.emit({ key, event: { ...ready, readOnly: state === 'read-only' } })
    if (state === 'exited')
      b.emit({ key, event: { type: 'exit', exitCode: 0 } })
    b.reply(open, 'controller')
    // The open reply is queued, but the shell has not been handed out yet.
    if (state === 'cancelled') controller.abort()
    await settled(
      assert.rejects(
        pending,
        state === 'cancelled'
          ? { name: 'AbortError' }
          : /Command shell unavailable/,
      ),
    )
    assert.equal(b.stopped, 1)
    assertNoDeadlines(t)
  })

test('one shell orders command events without copying opted-in output to subscribers', async (t) => {
  const controller = new AbortController()
  const f = await commandFixture(t, controller.signal)
  const { shell, seen } = f
  const { terminal } = shell
  // The startup signal no longer owns the connected shell.
  controller.abort()
  assert.equal(f.stopped, 0)
  assert.equal('detach' in terminal, false)
  assert.equal(terminal.send(input), false)
  assert.equal(shell.interrupt(), false)
  const resize = { type: 'resize', cols: 60, rows: 18 } as const
  assert.ok(terminal.send(resize))
  const sizing = f.next('send')
  assert.deepEqual(sizing.payload, resize)
  f.reply(sizing)
  let failed = 0
  shell.onCommand(() => {
    failed++
    throw Error('renderer')
  })
  let now = 100
  t.mock.method(performance, 'now', () => now)
  const pending = shell.run('cd /tmp\npwd', { capture: true })
  const request = f.next('command')
  assert.deepEqual(request.payload, {
    script: 'cd /tmp\npwd',
    ordinal: 1,
    capture: true,
  })
  await settled(assert.rejects(shell.run('other'), /busy/))
  assert.equal(terminal.send(input), false)
  assert.equal(terminal.commandId, undefined)
  now = 120
  f.emit({ commandStarted: 1 })
  const id = f.sessionId + ':1'
  assert.equal(terminal.commandId, id)
  const started = { type: 'started', id, source: 'shell' }
  assert.deepEqual(seen, [started])
  now = 127
  f.reply(request, {
    ...report,
    transcript: { text: 'selected', truncated: false },
  })
  const metadata = {
    id,
    source: 'shell',
    outcome: 'succeeded',
    exitCode: 0,
    cwd: '/tmp',
    durationMs: 7,
  }
  assert.deepEqual(await settled(pending), {
    ...metadata,
    output: { kind: 'text', scope: 'pty', text: 'selected', truncated: false },
  })
  assert.deepEqual(seen, [started, { type: 'completed', ...metadata }])
  assert.equal(failed, 1)
  const next = shell.run('false')
  const call = f.next('command')
  f.emit({ commandStarted: 2 })
  f.reply(call, { ...report, ordinal: 2, exitCode: 130 })
  const other = await settled(next)
  assert.equal(other.id, f.sessionId + ':2')
  assert.equal(other.outcome, 'failed')
  assert.deepEqual(other.output, { kind: 'unavailable', reason: 'disabled' })
  await f.close()
  assert.equal(terminal.send(resize), false)
  await settled(assert.rejects(shell.run('pwd'), /Command shell closed/))
})

test('command source and deadline limits accept both endpoints without sending invalid submissions', async (t) => {
  const f = await commandFixture(t)
  const { shell } = f
  const ascii = 'a'.repeat(65536)
  const unicode = '💡'.repeat(16384)
  // @ts-expect-error JS callers can pass other types
  await settled(assert.rejects(shell.run(42), /UTF-8 bytes/))
  const invalid = ['', ' \t', 'a\0b', '\udfff', ascii + 'b', unicode + 'b']
  for (const script of invalid)
    await settled(assert.rejects(shell.run(script), /UTF-8 bytes/))
  for (const timeoutMs of [0, NaN, 1.5, 2147483648])
    await settled(assert.rejects(shell.run('pwd', { timeoutMs }), /timeout/))
  await settled(
    // @ts-expect-error capture is explicit and boolean true only
    assert.rejects(shell.run('pwd', { capture: 'yes' }), /Invalid capture/),
  )
  assert.deepEqual(f.calls, [])
  for (const [ordinal, script, timeoutMs] of [
    [1, ':', 1],
    [2, ascii, 2147483647],
    [3, unicode, 100],
  ] as const) {
    const pending = shell.run(script, { timeoutMs })
    const call = f.next('command')
    assert.deepEqual(call.payload, { ordinal, script, capture: false })
    f.emit({ commandStarted: ordinal })
    f.reply(call, { ...report, ordinal })
    assert.equal((await settled(pending)).outcome, 'succeeded')
  }
  await f.close()
})

test('a late acknowledgement cannot send old keys into a new command', async (t) => {
  const f = await commandFixture(t)
  const { shell } = f
  const notices: string[] = []
  shell.terminal.subscribe((e) => {
    if (e.type === 'notice') notices.push(e.message)
  })
  const p = shell.run('read x')
  const call = f.next('command')
  f.emit({ commandStarted: 1 })
  assert.ok(shell.interrupt())
  // Fill the action limit and use most of the byte budget at the same
  // time. Both must be released when the old command ends.
  const queued = { ...input, text: 'a'.repeat(90) }
  for (let i = 1; i < 512; i++) assert.ok(shell.terminal.send(queued))
  assert.equal(shell.terminal.send(input), false)
  assert.equal(shell.interrupt(), false)
  const first = f.next('commandInput')
  assert.deepEqual(first.payload, {
    ordinal: 1,
    event: { type: 'input', text: '\x03' },
  })
  assert.deepEqual(f.calls, [])
  f.reply(call, report)
  await settled(p)
  const next = shell.run('sleep 10')
  const sleep = f.next('command')
  f.emit({ commandStarted: 2 })
  f.reply(first, true)
  await setImmediate()
  assert.deepEqual(f.calls, [])
  assert.equal(notices.filter((x) => x === 'Input queue full').length, 2)
  assert.deepEqual(
    notices.filter((x) => x.includes('discarded')),
    ['Command ended. Queued input discarded.'],
  )
  assert.ok(shell.terminal.send(input))
  const fresh = f.next('commandInput')
  assert.deepEqual(fresh.payload, { ordinal: 2, event: input })
  f.reply(sleep, { ...report, ordinal: 2, exitCode: 130 })
  assert.equal((await settled(next)).outcome, 'failed')
  // An acknowledgement received while idle cannot poison the attachment.
  f.reply(fresh, true)
  await setImmediate()
  assert.equal(f.stopped, 0)
  assert.equal(shell.interrupt(), false)
  await f.close()
})

for (const reason of [
  'deadline',
  'worker',
  'exit',
  'duplicate',
  'wrong id',
  'wrong start',
  'no start',
  'leaked text',
  'ambiguous text',
  'invalid cwd',
  'invalid status',
  'dispose',
])
  test(
    'uncertain command becomes unknown without replay on ' + reason,
    async (t) => {
      const f = await commandFixture(t)
      const { shell } = f
      const errors: string[] = []
      shell.terminal.subscribe((event) => {
        if (event.type === 'error') errors.push(event.message)
      })
      const pending = shell.run('sample', {
        timeoutMs: 100,
        capture: reason === 'ambiguous text' ? true : undefined,
      })
      const call = f.next('command')
      const started = reason !== 'no start' && reason !== 'wrong start'
      if (started) f.emit({ commandStarted: 1 })
      switch (reason) {
        case 'deadline':
          t.mock.timers.tick(100)
          break
        case 'worker':
          f.worker.onerror({ message: 'lost worker' })
          break
        case 'exit':
          f.emit({ key: f.key, event: { type: 'exit', exitCode: 7 } })
          break
        case 'duplicate':
          f.emit({ commandStarted: 1 })
          break
        case 'wrong id':
          f.reply(call, { ...report, ordinal: 2 })
          break
        case 'wrong start':
          f.emit({ commandStarted: 2 })
          f.reply(call, report)
          break
        case 'no start':
          f.reply(call, report)
          break
        case 'invalid cwd':
          f.reply(call, { ...report, cwd: '/\x07' })
          break
        case 'invalid status':
          f.reply(call, { ...report, exitCode: 256 })
          break
        case 'dispose':
          await f.close()
          break
        default:
          f.reply(call, {
            ...report,
            ambiguous: reason === 'ambiguous text',
            transcript: { text: 'private', truncated: false },
          })
      }
      const result = await settled(pending)
      if (reason === 'deadline') assert.deepEqual(errors, ['Command timed out'])
      if (reason === 'wrong id')
        assert.deepEqual(errors, ['Command outcome unknown'])
      assert.equal(
        f.seen.some((event) => event.type === 'started'),
        started,
      )
      assert.equal(result.source, 'unknown')
      assert.equal(result.outcome, 'unknown')
      assert.equal(result.exitCode, null)
      assert.equal(result.cwd, null)
      assert.deepEqual(result.output, {
        kind: 'unavailable',
        reason: 'unknown',
      })
      assert.doesNotMatch(JSON.stringify(result), /private/)
      assert.equal(shell.terminal.send(input), false)
      assert.equal(f.stopped, 1)
      f.reply(call, report)
      assert.equal(f.seen.filter((e) => e.type === 'completed').length, 1)
      await settled(assert.rejects(shell.run('sample')))
      assert.deepEqual(f.calls, [])
      assertNoDeadlines(t)
    },
  )

// A worker can lose synchronization with the JS package. Even when capture
// was requested, an invalid reply must never publish a partial transcript.
for (const [label, invalid] of Object.entries({
  empty: null,
  ordinal: { ...report, ordinal: 0 },
  fractional: { ...report, exitCode: 0.5 },
  negative: { ...report, exitCode: -1 },
  missing: { ...report, cwd: null },
  relative: { ...report, cwd: 'work' },
  oversized: { ...report, cwd: '/' + 'x'.repeat(4096) },
  unicode: { ...report, cwd: '/\ud800' },
  ambiguity: { ...report, ambiguous: 'false' },
  nontext: { ...report, transcript: { text: 'private\x1b', truncated: false } },
  malformed: {
    ...report,
    transcript: { text: 'private\ud800', truncated: true },
  },
  extra: {
    ...report,
    transcript: { text: 'private', truncated: false, scope: 'job' },
  },
  limit: {
    ...report,
    transcript: { text: 'x'.repeat(65537), truncated: true },
  },
})) {
  test('invalid command reply with capture enabled · ' + label, async (t) => {
    const f = await commandFixture(t)
    const pending = f.shell.run('pwd', { capture: true })
    const call = f.next('command')
    f.emit({ commandStarted: 1 })
    f.reply(call, invalid)
    const result = await settled(pending)
    assert.equal(result.outcome, 'unknown')
    assert.deepEqual(result.output, { kind: 'unavailable', reason: 'unknown' })
    assert.equal(f.stopped, 1)
    assert.equal(f.shell.terminal.send(input), false)
    assert.equal(f.seen.length, 2)
    assert.doesNotMatch(JSON.stringify(f.seen), /private|transcript|output/)
    assertNoDeadlines(t)
  })
}

test('maximum command metadata and transcript lengths remain valid', async (t) => {
  const f = await commandFixture(t)
  const pending = f.shell.run('pwd', { capture: true })
  const call = f.next('command')
  const cwd = '/' + 'x'.repeat(4095)
  const transcript = { text: '界'.repeat(65534) + '💡', truncated: true }
  f.emit({ commandStarted: 1 })
  f.reply(call, { ...report, cwd, exitCode: 255, transcript })
  const result = await settled(pending)
  assert.equal(result.outcome, 'failed')
  assert.equal(result.exitCode, 255)
  assert.equal(result.cwd, cwd)
  assert.deepEqual(result.output, { kind: 'text', scope: 'pty', ...transcript })
  assert.doesNotMatch(JSON.stringify(f.seen), /界|transcript|output/)
  await f.close()
})

test('disposal stops stalled command input instead of flushing into a dying VM', async (t) => {
  const f = await commandFixture(t)
  const { shell } = f
  const p = shell.run('read line')
  const call = f.next('command')
  f.emit({ commandStarted: 1 })
  assert.equal(shell.terminal.commandId, f.seen[0]?.id)
  for (const name of ['A', 'B', 'C'])
    assert.ok(shell.terminal.send({ ...input, text: name }))
  const sent = f.next('commandInput')
  const closing = shell.dispose()
  assert.equal(f.stopped, 1)
  assert.equal(shell.terminal.commandId, undefined)
  f.reply(sent)
  f.reply(call, report)
  assert.equal((await settled(p)).outcome, 'unknown')
  await settled(closing)
  assert.deepEqual(f.calls, [])
  assertNoDeadlines(t)
})

test('queued starts cannot arrive after disposal and capture requires an own option', async (t) => {
  const f = await commandFixture(t)
  await settled(
    assert.rejects(
      f.shell.run('pwd', Object.create({ capture: true })),
      /capture/,
    ),
  )
  const p = f.shell.run('pwd')
  f.next('command')
  const closing = f.shell.dispose()
  f.emit({ commandStarted: 1 })
  await settled(closing)
  assert.deepEqual(
    f.seen.map((e) => e.type),
    ['completed'],
  )
  assert.equal((await settled(p)).outcome, 'unknown')
})

test('only an acknowledged Ctrl+C and exit 130 report an interruption', async (t) => {
  const f = await commandFixture(t)
  const ctrlC = { type: 'key', action: 'press', code: 'KeyC', mods: 2 } as const
  const raw = { type: 'input', text: '\x03' } as const
  const actions = [
    ['interrupt', 130, 'interrupted'],
    [raw, 130, 'interrupted'],
    [ctrlC, 130, 'interrupted'],
    [{ ...ctrlC, action: 'repeat' }, 130, 'interrupted'],
    [{ ...ctrlC, action: 'release' }, 130, 'failed'],
    [{ ...ctrlC, code: 'KeyX' }, 130, 'failed'],
    [{ ...ctrlC, mods: 0 }, 130, 'failed'],
    [{ type: 'paste', text: '\x03' }, 130, 'failed'],
    [input, 130, 'failed'],
    [ctrlC, 0, 'succeeded'],
    [ctrlC, 255, 'failed'],
  ] as const
  for (const [i, [event, exitCode, expected]] of actions.entries()) {
    const ordinal = i + 1
    const pending = f.shell.run('sample')
    const call = f.next('command')
    f.emit({ commandStarted: ordinal })
    const interrupt = event === 'interrupt'
    assert.ok(interrupt ? f.shell.interrupt() : f.shell.terminal.send(event))
    const action = f.next('commandInput')
    assert.deepEqual(action.payload, {
      ordinal,
      event: interrupt ? raw : event,
    })
    f.reply(action, true)
    f.reply(call, { ...report, ordinal, exitCode })
    const result = await settled(pending)
    assert.equal(result.outcome, expected, JSON.stringify(event))
    assert.equal(result.exitCode, exitCode)
    assert.equal(f.shell.terminal.commandId, undefined)
  }
  await f.close()
})

test('a late Ctrl+C discarded by the worker cannot turn an ordinary 130 into an interruption', async (t) => {
  const f = await commandFixture(t)
  const notices: string[] = []
  f.shell.terminal.subscribe((e) => {
    if (e.type === 'notice') notices.push(e.message)
  })
  const pending = f.shell.run('/bin/sh -c "exit 130"')
  const call = f.next('command')
  f.emit({ commandStarted: 1 })
  assert.ok(f.shell.interrupt())
  f.reply(f.next('commandInput'), false)
  f.reply(call, { ...report, exitCode: 130 })
  assert.equal((await settled(pending)).outcome, 'failed')
  assert.deepEqual(notices, ['Command ended. Input discarded.'])
  await f.close()
})

test('command listeners are bounded, replaceable, independent and revoked on exit', async (t) => {
  const f = await commandFixture(t)
  const { shell } = f
  // @ts-expect-error A JavaScript caller can pass a non-function.
  assert.throws(() => shell.onCommand(null), /Command subscription unavailable/)
  const listeners = Array.from({ length: 7 }, () => shell.onCommand(() => {}))
  assert.throws(() => shell.onCommand(() => {}), /Too many/)
  for (const off of listeners) {
    off()
    off()
  }
  let revokedCalls = 0
  const remove = shell.onCommand((e) => {
    e.id = 'changed'
    revoke()
  })
  const revoke = shell.onCommand(() => revokedCalls++)
  let id
  shell.onCommand((e) => {
    id = e.id
  })
  for (const [i, ambiguous] of [false, true].entries()) {
    const ordinal = i + 1
    const pending = shell.run('sample', { capture: true })
    const call = f.next('command')
    f.emit({ commandStarted: ordinal })
    f.reply(call, { ...report, ordinal, ambiguous })
    const result = await settled(pending)
    assert.equal(result.id, id)
    assert.deepEqual(result.output, {
      kind: 'unavailable',
      reason: ambiguous ? 'ambiguous' : 'nonlinear',
    })
  }
  remove()
  assert.equal(revokedCalls, 0)
  f.emit({ key: f.key, event: { type: 'exit', exitCode: 0 } })
  assert.equal(f.stopped, 1)
  assert.throws(() => shell.onCommand(() => {}), /unavailable/)
  assertNoDeadlines(t)
})

test('command shell startup also bounds a silent PTY open', async (t) => {
  const { b, pending } = await openingCommandShell(t)
  t.mock.timers.tick(59999)
  assert.equal(b.stopped, 0)
  t.mock.timers.tick(1)
  await settled(assert.rejects(pending, /Command shell open timed out/))
  assert.equal(b.stopped, 1)
  assertNoDeadlines(t)
})

test('a malformed input acknowledgement ends the shell, without replay', async (t) => {
  const f = await commandFixture(t)
  const pending = f.shell.run('read line')
  f.next('command')
  f.emit({ commandStarted: 1 })
  assert.ok(f.shell.terminal.send(input))
  assert.ok(f.shell.terminal.send(input))
  f.reply(f.next('commandInput'), 'ok')
  assert.equal((await settled(pending)).outcome, 'unknown')
  assert.equal(f.stopped, 1)
  assert.equal(
    f.calls.some((c) => c.method === 'commandInput'),
    false,
  )
  assertNoDeadlines(t)
})

test('ordinary guests reject unsolicited command events without an open shell', async (t) => {
  const b = bridge(t)
  const guest = await b.boot()
  b.emit({ commandStarted: 1 })
  assert.equal(b.stopped, 1)
  await settled(assert.rejects(guest.list(), /Invalid worker message/))
  await b.close(guest)
})

test('an idle command view can scroll but cannot type', async (t) => {
  const f = await commandFixture(t)
  const scroll = { type: 'scroll', delta: -2 } as const
  assert.ok(f.shell.terminal.send(scroll))
  assert.equal(f.shell.terminal.send(input), false)
  const action = f.next('send')
  assert.deepEqual(action.payload, scroll)
  f.reply(action)
  await setImmediate()
  assert.deepEqual(f.calls, [])
  await f.close()
})

test('an unsolicited start cannot activate an idle terminal', async (t) => {
  const f = await commandFixture(t)
  f.emit({ commandStarted: 1 })
  assert.equal(f.stopped, 1)
  assert.equal(f.shell.terminal.commandId, undefined)
  assert.equal(f.shell.terminal.send(input), false)
  assert.deepEqual(f.seen, [])
  assert.deepEqual(f.calls, [])
  assertNoDeadlines(t)
})

test('the default deadline includes delivery even if the shell never starts the command', async (t) => {
  const f = await commandFixture(t)
  t.mock.method(performance, 'now', () => Date.now())
  const pending = f.shell.run('work')
  f.next('command')
  t.mock.timers.tick(299999)
  assert.equal(f.stopped, 0)
  assert.equal(f.shell.interrupt(), false)
  t.mock.timers.tick(1)
  const result = await settled(pending)
  assert.equal(result.durationMs, 300000)
  assert.equal(result.source, 'unknown')
  assert.equal(f.stopped, 1)
  assert.deepEqual(
    f.seen.map((event) => event.type),
    ['completed'],
  )
  assert.deepEqual(f.calls, [])
  assertNoDeadlines(t)
})

function imageEvent(sessionId: string, sequence: number, rgba: string) {
  return {
    type: 'snapshot',
    sessionId,
    sequence,
    snapshot: {
      cols: 8,
      rows: 4,
      cursorRow: 0,
      cursorCol: 0,
      cursorVisible: false,
      isAltScreen: false,
      cells: [],
      visibleLines: [],
      graphics: {
        tileSize: 128,
        images: [{ id: 7, width: 1, height: 1, tiles: [{ key: 1, rgba }] }],
        placements: [
          {
            id: 7,
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            sx: 0,
            sy: 0,
            sw: 1,
            sh: 1,
            z: 0,
          },
        ],
      },
    },
  }
}

test('attachment-local tiles and acknowledgements survive a listener editing the delivered event', async (t) => {
  const b = bridge(t)
  const guest = await b.boot()
  const pixels: string[] = []
  const { lease, key } = await b.open(guest, (event) => {
    if (event.type !== 'snapshot') return
    const images = event.snapshot.graphics!.images
    pixels.push(images[0]!.tiles[0]!.rgba)
    images.length = 0
    Object.assign(event, { type: 'notice' })
  })
  const red = '/wAA/w=='
  for (const [seq, rgba] of [
    [1, red],
    [2, ''],
  ] as const) {
    b.emit({ key, event: imageEvent(lease.sessionId, seq, rgba) })
    assert.deepEqual(b.next('ack'), { key, method: 'ack' })
  }
  assert.deepEqual(pixels, [red, red])
  const detach = lease.detach()
  await setImmediate()
  b.reply(b.next('detach'))
  await settled(detach)
  const next = await b.open(guest, () => {})
  assert.notEqual(next.key, key)
  b.emit({ key, event: imageEvent(lease.sessionId, 3, '') })
  assert.deepEqual(b.next('ack'), { key, method: 'ack' })
  assert.deepEqual(pixels, [red, red])
  // A new viewer must have its own base even when a tile key is reused.
  b.emit({ key: next.key, event: imageEvent(next.lease.sessionId, 1, '') })
  assert.equal(b.stopped, 1)
  assert.equal(next.lease.send({ type: 'input', text: 'revoked' }), false)
  assert.deepEqual(b.calls, [])
  await b.close(guest)
})
