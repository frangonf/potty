import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createGuest as runtimeGuest } from '../dist/runtime/packages/session/guest.mjs'
import type { Action, Event } from '../packages/session/src/index.ts'
import type { GuestRequest } from '../packages/session/src/types.ts'

const createGuest =
  runtimeGuest as typeof import('../packages/session/src/guest.ts').createGuest

async function setup(
  t: TestContext,
  stall: 'open' | 'detach' | 'list' | 'send' | 'both',
) {
  const calls: string[] = []
  const sent: Action[] = []
  const pending: Array<(error?: string) => void> = []
  let release = false
  let end: () => void
  class Worker {
    onmessage!: (event: { data: unknown }) => void
    postMessage({ method, key, request, payload }: GuestRequest) {
      calls.push(method)
      if (method === 'send') {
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
    sent,
    pending,
    exit: () => end(),
    resume(error?: string) {
      release = true
      for (const reply of pending.splice(0)) reply(error)
    },
  }
}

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
    await shutdown
    if (stall === 'open') await assert.rejects(opening, /Guest closed/)
    assert.equal(calls.filter((method) => method === 'terminate').length, 1)
  })
}

test('a full guest request queue still allows detach and disposal', async (t) => {
  const { guest, calls, sent } = await setup(t, 'list')
  const events: Event[] = []
  const lease = await guest.create((m) => events.push(m))
  const reads = Array.from({ length: 256 }, () =>
    guest.list().catch((error) => error.message),
  )
  await assert.rejects(guest.list(), /Worker queue full/)
  assert.equal(lease.send({ type: 'input', text: 'blocked' }), false)
  assert.equal(events.at(-1)?.type, 'notice')
  assert.deepEqual(sent, [])
  await lease.detach()
  await guest.dispose()
  assert.deepEqual(calls.slice(-3), ['detach', 'dispose', 'terminate'])
  assert.ok(
    (await Promise.all(reads)).every((message) => message === 'Guest closed'),
  )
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
  await released
  const controller = await next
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
  await Promise.all([a.detach(), b.detach()])
  assert.equal(sent.filter((m) => m.type === 'input').length, 3)
  assert.equal(sent.filter((m) => m.type === 'scroll').length, 512)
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
      await assert.rejects(release, /Input refused|delivery is unknown/)
      assert.equal(calls.filter((method) => method === 'detach').length, 1)
    }
    assert.equal(owner.send({ type: 'kill' }), false)
    resume()
    await setImmediate()
    assert.deepEqual(sent, before)
    await guest.dispose()
  })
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
    await assert.rejects(release, /delivery is unknown/)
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
