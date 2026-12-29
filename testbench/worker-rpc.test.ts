import test from 'node:test'
import assert from 'node:assert/strict'
import { driver } from '../dist/runtime/packages/netbird/driver.mjs'
import { createGuest as runtimeGuest } from '../dist/runtime/packages/session/guest.mjs'
import { assertNoDeadlines, settled } from './settled.ts'

const createGuest =
  runtimeGuest as typeof import('../packages/session/src/guest.ts').createGuest

class StubWorker {
  static current: StubWorker
  constructor() {
    StubWorker.current = this
  }
  static reply: (method: string) => unknown
  onmessage!: (event: { data: unknown }) => void
  postMessage({
    method,
    id,
    request,
  }: {
    method: string
    id?: number
    request?: number
  }) {
    const value = StubWorker.reply(method)
    queueMicrotask(() => this.onmessage({ data: { id, request, value } }))
  }
  terminate() {}
}

test('worker clients reject replies that do not match the outstanding operation', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  for (const [name, value] of Object.entries({
    Worker: StubWorker,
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
  const invalid: Record<string, unknown> = {
    list: { mode: 'guest', project: 'test', sessions: [null] },
    setSessionLimit: 9,
    netbirdStatus: { ping: null },
    status: { targetState: 'Idle' },
    dial: -1,
    ping: 'true',
    lookup: 42,
  }
  StubWorker.reply = (method) => invalid[method]
  const guest = await settled(
    createGuest({
      netbird: { setupKey: '00000000-0000-0000-0000-000000000001' },
    }),
  )
  try {
    await settled(assert.rejects(guest.list(), /Invalid worker/))
    await settled(assert.rejects(guest.setSessionLimit(2), /session limit/i))
    await settled(assert.rejects(guest.netbirdStatus!(), /Invalid worker/))
    let delivered = false
    guest.onNetbirdStatus!(() => {
      delivered = true
    })
    StubWorker.current.onmessage({ data: { networkStatus: { ping: null } } })
    assert.equal(delivered, false)
    await settled(assert.rejects(guest.list(), /Invalid worker message/))
  } finally {
    await settled(guest.dispose())
  }
  assertNoDeadlines(t)
  const peer = driver(new URL('http://localhost'), () => {}, undefined)
  try {
    await settled(assert.rejects(peer.status(''), { code: 'IO' }))
    await settled(
      assert.rejects(peer.dial('tcp', 'example.test', 80), { code: 'IO' }),
    )
    await settled(assert.rejects(peer.lookup('example.test'), { code: 'IO' }))
    await settled(assert.rejects(peer.ping('100.64.0.1', 2), { code: 'IO' }))
    StubWorker.reply = (method) =>
      method === 'dial' ? 1 : method === 'read' ? 'bytes' : undefined
    const socket = await settled(peer.dial('tcp', 'example.test', 80))
    await settled(assert.rejects(socket.read(), { code: 'IO' }))
    StubWorker.reply = () => null
    assert.equal(await settled(socket.read()), null)
  } finally {
    peer.terminate()
  }
})
