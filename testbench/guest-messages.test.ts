import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import * as runtime from '../dist/runtime/packages/session/guest.mjs'
import type {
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

const { createGuest, runGuestRecipe } =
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
      let other: Attachment
      let accepted: boolean | undefined
      await b.open(guest, (event) => {
        if (event.type === 'error') {
          accepted = other.send({ type: 'input', text: 'too late' })
          if (throws) throw Error('listener failed')
        }
      })
      other = (await b.open(guest, (event) => seen.push(event))).lease
      const pending = assert.rejects(guest.list(), /worker stopped/)
      const list = b.next('list')
      assert.doesNotThrow(() => b.worker.onerror({ message: 'worker stopped' }))
      await settled(pending)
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
