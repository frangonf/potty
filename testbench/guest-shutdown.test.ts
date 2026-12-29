import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createGuest as runtimeGuest } from '../dist/runtime/packages/session/guest.mjs'
import { sessions as runtimeSessions } from '../dist/runtime/packages/session/index.mjs'
import type {
  Action,
  Event,
  OpenOptions,
} from '../packages/session/src/index.ts'
import type { GuestRequest } from '../packages/session/src/types.ts'

const createGuest =
  runtimeGuest as typeof import('../packages/session/src/guest.ts').createGuest
const sessions =
  runtimeSessions as typeof import('../packages/session/src/index.ts').sessions

// Worker replies in this fixture use microtasks. Once the fake clock has
// advanced or replies resume, a stalled release must fail by the next turn.
async function settled<T>(promise: Promise<T>) {
  let done = false
  const finish = () => {
    done = true
  }
  void promise.then(finish, finish)
  await setImmediate()
  assert.ok(done, 'Worker operation still pending')
  return promise
}

async function setup(
  t: TestContext,
  stall: 'open' | 'detach' | 'list' | 'send' | 'both',
) {
  const calls: string[] = []
  const opened: OpenOptions[] = []
  const sent: Action[] = []
  const pending: Array<(error?: string) => void> = []
  let release = false
  let end: () => void
  class Worker {
    onmessage!: (event: { data: unknown }) => void
    postMessage({ method, key, request, payload }: GuestRequest) {
      calls.push(method)
      if (method === 'open') opened.push(structuredClone(payload))
      if (method === 'send') {
        // Bound the fake worker too. A replay loop would starve the event loop.
        if (sent.length >= 1024) throw Error('Repeated worker input')
        sent.push(structuredClone(payload))
        if ((stall === 'send' || stall === 'both') && !release) {
          pending.push((error) => this.onmessage({ data: { request, error } }))
          return
        }
      } else if (method === stall || (stall === 'both' && method === 'detach'))
        return
      queueMicrotask(() => {
        if (method === 'open') {
          end = () =>
            this.onmessage({
              data: { key, event: { type: 'exit', exitCode: 0 } },
            })
          this.onmessage({
            data: {
              key,
              event: {
                type: 'ready',
                sessionId: payload.sessionId ?? crypto.randomUUID(),
                name: 'Test',
                pid: 1,
                readOnly: !!payload.observe,
              },
            },
          })
        }
        const value =
          method === 'open'
            ? 'viewer'
            : method === 'list'
              ? { project: 'fixture', mode: 'guest', sessions: [] }
              : undefined
        this.onmessage({ data: { request, value } })
      })
    }
    terminate() {
      calls.push('terminate')
    }
  }
  for (const [name, value] of Object.entries({
    Worker,
    location: { origin: 'http://localhost' },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() =>
      previous
        ? Object.defineProperty(globalThis, name, previous)
        : Reflect.deleteProperty(globalThis, name),
    )
  }
  return {
    guest: await createGuest(),
    calls,
    opened,
    sent,
    pending,
    exit: () => end(),
    resume(error?: string) {
      release = true
      for (const reply of pending.splice(0)) reply(error)
    },
  }
}

test('changing open options cannot demote a controller or promote a watcher', async (t) => {
  const { guest, sent, resume } = await setup(t, 'send')
  const options = { observe: false }
  const owner = await guest.open(options, () => {})
  options.observe = true
  const watching = { sessionId: owner.sessionId, observe: true }
  const watcher = await guest.open(watching, () => {})
  watching.observe = false
  const input = { type: 'input' as const, text: 'owned' }
  assert.equal(watcher.readOnly, true)
  assert.equal(watcher.send(input), false)
  assert.equal(owner.readOnly, false)
  assert.equal(owner.send(input), true)
  resume()
  await guest.dispose()
  assert.deepEqual(sent, [input])
})

test('a queued watch keeps its original target and access while the prior controller drains', async (t) => {
  const { guest, opened, resume } = await setup(t, 'send')
  const owner = await guest.create(() => {})
  assert.ok(owner.send({ type: 'input', text: 'finishing' }))
  const release = owner.detach()
  const watch = { sessionId: owner.sessionId, observe: true }
  const pending = guest.open(watch, () => {})
  watch.observe = false
  watch.sessionId = crypto.randomUUID()
  resume()
  const [, watcher] = await settled(Promise.all([release, pending]))
  assert.deepEqual(opened, [{}, { sessionId: owner.sessionId, observe: true }])
  assert.equal(watcher.readOnly, true)
  assert.equal(watcher.send({ type: 'kill' }), false)
  await guest.dispose()
})

test('a provider receives the approved arguments even if the ready callback edits the options', async () => {
  const seen: OpenOptions[] = []
  const workspace = sessions({
    async list() {
      return { project: 'fixture', mode: 'guest', sessions: [] }
    },
    async open(options, receive) {
      receive({
        type: 'ready',
        sessionId: crypto.randomUUID(),
        pid: 1,
        name: 'Test',
        readOnly: false,
      })
      seen.push(options)
      return { id: 'viewer', send: () => true, async detach() {} }
    },
  })
  // Dropping a non-enumerable watch flag or inherited target could turn a
  // read-only request into a controller or a new shell.
  for (const invalid of [
    null,
    [],
    { observe: 'false' },
    Object.create({ sessionId: crypto.randomUUID() }),
    Object.defineProperty({ sessionId: crypto.randomUUID() }, 'observe', {
      value: true,
    }),
  ])
    await assert.rejects(
      workspace.open(invalid as OpenOptions, () => {}),
      /Invalid session options|Invalid observation mode/,
    )
  for (const argv of ['invalid', null, [], ['not-absolute']] as unknown[]) {
    await assert.rejects(
      workspace.create(() => {}, { argv: argv as string[] }),
      /Invalid task arguments/,
    )
  }
  const launch = { name: 'reviewed', argv: ['/bin/echo', 'original'] }
  await workspace.create(() => {
    launch.argv[1] = 'changed'
    launch.name = 'changed'
  }, launch)
  assert.deepEqual(seen, [
    { name: 'reviewed', argv: ['/bin/echo', 'original'] },
  ])
  await workspace.dispose()
})

for (const stall of ['open', 'detach'] as const) {
  test('guest shutdown bounds a stalled ' + stall, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { guest, calls } = await setup(t, stall)
    const opening = guest.create(() => {})
    if (stall === 'detach') await opening
    const shutdown = guest.dispose()
    assert.equal(guest.dispose(), shutdown)
    await setImmediate()
    assert.equal(calls.at(-1), stall)
    t.mock.timers.tick(4500)
    assert.equal(calls.at(-1), 'terminate')
    await settled(shutdown)
    if (stall === 'open') await assert.rejects(opening, /Guest closed/)
    assert.equal(calls.filter((method) => method === 'terminate').length, 1)
  })
}

test('a full guest request queue still allows detach and disposal', async (t) => {
  const { guest, calls, sent } = await setup(t, 'list')
  const events: Event[] = []
  const lease = await guest.create((m) => events.push(m))
  const hold = () => guest.list().catch((error) => error.message)
  const reads = Array.from({ length: 239 }, hold)
  // The write itself uses slot 240 until its acknowledgement arrives.
  const accepted = { type: 'input' as const, text: 'accepted' }
  assert.ok(lease.send(accepted))
  assert.equal(lease.send({ type: 'input', text: 'blocked' }), false)
  await setImmediate()
  assert.ok(lease.send(accepted))
  await setImmediate()
  reads.push(...Array.from({ length: 17 }, hold))
  await assert.rejects(guest.list(), /Worker queue full/)
  assert.equal(lease.send({ type: 'input', text: 'blocked' }), false)
  assert.deepEqual(
    events.filter((event) => event.type === 'notice'),
    Array(2).fill({ type: 'notice', message: 'Input queue full' }),
  )
  assert.deepEqual(sent, [accepted, accepted])
  await lease.detach()
  await guest.dispose()
  assert.deepEqual(calls.slice(-3), ['detach', 'dispose', 'terminate'])
  assert.ok(
    (await Promise.all(reads)).every((message) => message === 'Guest closed'),
  )
})

test('exactly 65536 UTF-8 bytes fit and each acknowledgement restores capacity', async (t) => {
  const { guest, sent, pending, resume } = await setup(t, 'send')
  const lease = await guest.create(() => {})
  const part = { type: 'input' as const, text: 'é'.repeat(8000) }
  part.text += 'x'.repeat(16384 - Buffer.byteLength(JSON.stringify(part)))
  const oversized = { ...part, text: part.text + 'x' }
  for (let i = 0; i < 3; i++) assert.ok(lease.send(part))
  assert.equal(lease.send(oversized), false)
  assert.ok(lease.send(part))
  assert.equal(lease.send({ type: 'kill' }), false)
  assert.equal(sent.length, 1)

  pending.shift()!()
  await setImmediate()
  assert.equal(sent.length, 2)
  assert.equal(lease.send(oversized), false)
  assert.ok(lease.send(part))
  resume()
  await setImmediate()
  assert.equal(sent.length, 5)
  assert.ok(lease.send(part))
  await settled(lease.detach())
  assert.deepEqual(
    sent.map((event) => Buffer.byteLength(JSON.stringify(event))),
    Array(6).fill(16384),
  )
  await guest.dispose()
})

test('delayed guest input stays ordered and drains before the next controller opens', async (t) => {
  const { guest, calls, sent, pending, resume } = await setup(t, 'send')
  const owner = await guest.create(() => {})
  const observer = await guest.watch(owner.sessionId, () => {})
  assert.equal(observer.send({ type: 'kill' }), false)
  const expected: Action[] = []
  for (let i = 0; i < 302; i++) {
    const event: Action =
      i % 30
        ? { type: 'input', text: String(i) }
        : { type: 'resize', cols: 80 + (i % 7), rows: 24 }
    expected.push({ ...event })
    assert.ok(owner.send(event))
    if (event.type === 'input') event.text = 'changed after send'
  }
  assert.equal(pending.length, 1)
  const released = owner.detach()
  const next = guest.attach(owner.sessionId, () => {})
  assert.equal(owner.send({ type: 'kill' }), false)
  await setImmediate()
  assert.ok(!calls.includes('detach'))
  resume()
  const [, controller] = await settled(Promise.all([released, next]))
  assert.deepEqual(sent, expected)
  assert.deepEqual(calls.slice(-2), ['detach', 'open'])
  assert.ok(controller.send({ type: 'input', text: 'new' }))
  await guest.dispose()
  assert.deepEqual(sent, [...expected, { type: 'input', text: 'new' }])
})

test('guest pressure refuses input visibly by event count and UTF-8 bytes', async (t) => {
  const { guest, sent, resume } = await setup(t, 'send')
  const events: Event[] = []
  const collect = (m: Event) => events.push(m)
  const a = await guest.create(collect)
  const b = await guest.create(collect)
  const large = { type: 'input' as const, text: 'é'.repeat(8192) }
  const small = { type: 'scroll' as const, delta: 1 }
  for (let i = 0; i < 3; i++) assert.ok(a.send(large))
  assert.equal(a.send(large), false)
  for (let i = 0; i < 512; i++) assert.ok(b.send(small))
  assert.equal(b.send(small), false)
  assert.deepEqual(
    events.filter((m) => m.type === 'notice'),
    Array(2).fill({ type: 'notice', message: 'Input queue full' }),
  )
  resume()
  await setImmediate()
  assert.ok(b.send(small))
  await settled(Promise.all([a.detach(), b.detach()]))
  assert.equal(sent.filter((m) => m.type === 'input').length, 3)
  assert.equal(sent.filter((m) => m.type === 'scroll').length, 513)
  await guest.dispose()
})

for (const reason of ['exit', 'rejection', 'timeout'] as const) {
  test('guest input never replays after ' + reason, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { guest, calls, sent, exit, resume } = await setup(t, 'send')
    const events: Event[] = []
    const owner = await guest.create((m) => events.push(m))
    for (let i = 0; i < 302; i++)
      assert.ok(owner.send({ type: 'input', text: String(i) }))
    const before = sent.slice()
    if (reason === 'exit') {
      exit()
      assert.equal(events.at(-1)?.type, 'exit')
    } else {
      const release = owner.detach()
      await setImmediate()
      if (reason === 'rejection') resume('Input refused')
      else t.mock.timers.tick(5000)
      await settled(
        assert.rejects(release, /Input refused|delivery is unknown/),
      )
      assert.equal(calls.filter((method) => method === 'detach').length, 1)
    }
    assert.equal(owner.send({ type: 'kill' }), false)
    resume()
    await setImmediate()
    assert.deepEqual(sent, before)
    await guest.dispose()
  })
}

test('a successful release cancels its handoff deadline', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const { guest, resume } = await setup(t, 'send')
  const owner = await guest.create(() => {})
  assert.ok(owner.send({ type: 'input', text: 'first' }))
  const release = owner.detach()
  await setImmediate()
  resume()
  await settled(release)
  // runAll advances the mock clock to the final pending timer, if any.
  const now = Date.now()
  t.mock.timers.runAll()
  assert.equal(Date.now(), now)
  await settled(guest.dispose())
})

test('a lost detach reply without pending input reports only the release timeout', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { guest, calls } = await setup(t, 'detach')
  const owner = await guest.create(() => {})
  const release = owner.detach()
  await setImmediate()
  t.mock.timers.tick(4000)
  await settled(assert.rejects(release, { message: 'Detach timed out.' }))
  assert.equal(calls.filter((method) => method === 'detach').length, 1)
  await settled(guest.dispose())
})

test('a timed-out handoff cannot drop a second viewer’s outstanding input or its queue', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { guest, calls, sent, resume } = await setup(t, 'send')
  const first = await guest.create(() => {})
  const second = await guest.create(() => {})
  const input = (text: string) => ({ type: 'input' as const, text })
  assert.ok(first.send(input('sent')))
  assert.ok(first.send(input('abandoned')))
  assert.ok(second.send(input('pending')))
  assert.ok(second.send(input('queued')))
  const release = first.detach()
  await setImmediate()
  t.mock.timers.tick(3999)
  await setImmediate()
  assert.ok(!calls.includes('detach'))
  t.mock.timers.tick(1)
  await settled(assert.rejects(release, /delivery is unknown/))
  assert.equal(calls.filter((method) => method === 'detach').length, 1)
  resume()
  await setImmediate()
  assert.ok(second.send(input('fresh')))
  await settled(guest.dispose())
  assert.deepEqual(sent, ['sent', 'pending', 'queued', 'fresh'].map(input))
})

for (const reply of ['acknowledged', 'lost']) {
  test(
    'guest exit interrupts a pending handoff with an unsent tail · first reply ' +
      reply,
    async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] })
      const { guest, sent, exit, resume } = await setup(t, 'send')
      const owner = await guest.create(() => {})
      assert.ok(owner.send({ type: 'input', text: 'in flight' }))
      assert.ok(owner.send({ type: 'input', text: 'unsent' }))
      const release = owner.detach()
      await setImmediate()
      exit()
      if (reply === 'lost') t.mock.timers.tick(4000)
      else resume()
      await settled(
        assert.rejects(
          release,
          reply === 'lost' ? /delivery is unknown/ : /Guest input interrupted/,
        ),
      )
      resume()
      await settled(guest.dispose())
      assert.deepEqual(sent, [{ type: 'input', text: 'in flight' }])
    },
  )
}

test(
  'a guest handoff cannot stall on both input and detach or strand RPC slots',
  { timeout: 2000 },
  async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { guest, calls, sent, resume } = await setup(t, 'both')
    const owner = await guest.create(() => {})
    assert.ok(owner.send({ type: 'input', text: 'first' }))
    assert.ok(owner.send({ type: 'input', text: 'second' }))
    const release = owner.detach()
    await setImmediate()
    t.mock.timers.tick(4500)
    await settled(assert.rejects(release, /delivery is unknown/))
    assert.equal(calls.at(-1), 'detach')
    await Promise.all(Array.from({ length: 256 }, () => guest.list()))
    resume()
    await guest.dispose()
    assert.deepEqual(sent, [{ type: 'input', text: 'first' }])
  },
)

test('a running guest reports failed delivery once and drops the unsent tail', async (t) => {
  const { guest, calls, sent, resume } = await setup(t, 'send')
  const events: Event[] = []
  const owner = await guest.create((m) => events.push(m))
  assert.ok(owner.send({ type: 'input', text: 'first' }))
  assert.ok(owner.send({ type: 'input', text: 'second' }))
  resume('Input refused')
  await setImmediate()
  assert.deepEqual(
    events.filter((m) => m.type === 'error'),
    [{ type: 'error', message: 'Input refused' }],
  )
  assert.equal(owner.send({ type: 'kill' }), false)
  assert.deepEqual(sent, [{ type: 'input', text: 'first' }])
  await guest.dispose()
  assert.equal(calls.filter((method) => method === 'detach').length, 1)
})
