import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createGuest as runtimeGuest } from '../dist/runtime/packages/session/guest.mjs'

const createGuest =
  runtimeGuest as typeof import('../packages/session/src/guest.ts').createGuest

async function setup(t: TestContext, stall: 'open' | 'detach' | 'list') {
  const calls: string[] = []
  class Worker {
    onmessage!: (event: { data: unknown }) => void
    postMessage({
      method,
      key,
      request,
    }: {
      method: string
      key: number
      request: number
    }) {
      calls.push(method)
      if (method === stall) return
      queueMicrotask(() => {
        if (method === 'open')
          this.onmessage({
            data: {
              key,
              event: {
                type: 'ready',
                sessionId: crypto.randomUUID(),
                name: 'Test',
                pid: 1,
                readOnly: false,
              },
            },
          })
        this.onmessage({
          data: { request, value: method === 'open' ? 'viewer' : undefined },
        })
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
  return { guest: await createGuest(), calls }
}

for (const stall of ['open', 'detach'] as const) {
  test('guest shutdown bounds a stalled ' + stall, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const { guest, calls } = await setup(t, stall)
    const opening = guest.create(() => {})
    if (stall === 'detach') await opening
    const shutdown = guest.dispose()
    assert.equal(guest.dispose(), shutdown)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(calls.at(-1), stall)
    t.mock.timers.tick(4500)
    assert.equal(calls.at(-1), 'terminate')
    await shutdown
    if (stall === 'open') await assert.rejects(opening, /Guest closed/)
    assert.equal(calls.filter((method) => method === 'terminate').length, 1)
  })
}

test('a full guest request queue still allows detach and disposal', async (t) => {
  const { guest, calls } = await setup(t, 'list')
  const lease = await guest.create(() => {})
  const reads = Array.from({ length: 256 }, () =>
    guest.list().catch((error) => error.message),
  )
  await assert.rejects(guest.list(), /Worker queue full/)
  await lease.detach()
  await guest.dispose()
  assert.deepEqual(calls.slice(-3), ['detach', 'dispose', 'terminate'])
  assert.ok(
    (await Promise.all(reads)).every((message) => message === 'Guest closed'),
  )
})
