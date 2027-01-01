import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  pairPrivateService,
  type PrivateServiceOptions,
} from '../packages/network/src/connect-private.ts'
import type { NetbirdClient } from '../packages/netbird/src/index.ts'

const host = '100.100.70.20'
const port = 8000

// Compile-time compatibility without calling a VPN or resolving any names.
const asClient = (peer: NetbirdClient): PrivateServiceOptions['client'] => peer
void asClient

function fixture(
  response = 'HTTP/1.1 200 OK\r\nSet-Cookie: token=private\r\nContent-Type: text/plain\r\nContent-Length: 4\r\n\r\ntest',
) {
  const calls: string[] = []
  const writes: Uint8Array[] = []
  let terminated = 0
  let lost: (() => void) | undefined
  const client: PrivateServiceOptions['client'] = {
    allows(ip) {
      return ip === host
    },
    onStatus(listener) {
      lost = () => listener(null)
      return () => {
        lost = undefined
      }
    },
    async status() {
      return { management: true, synced: true }
    },
    async dial(target) {
      calls.push(target.host + ':' + target.port + '/' + target.protocol)
      const pending = Promise.withResolvers<Uint8Array | null>()
      const end = Promise.withResolvers<null>()
      let first = true
      return {
        async read() {
          if (!first) return end.promise
          first = false
          return pending.promise
        },
        async write(bytes) {
          writes.push(bytes)
          pending.resolve(new TextEncoder().encode(response))
        },
        async end() {
          end.resolve(null)
        },
        close() {
          terminated++
          pending.resolve(null)
          end.resolve(null)
        },
      }
    },
  }
  return {
    options: { client, host, port, expiresAt: Date.now() + 15000 },
    calls,
    written: () => Buffer.concat(writes).toString(),
    drop: () => lost?.(),
    closed: () => terminated,
  }
}

const request = (path: string, init?: RequestInit) =>
  new Request('http://localhost' + path, init)
test('a borrowed NetBird client can serve one fixed private API without exposing its identity', async (t) => {
  const lab = fixture()
  const view = pairPrivateService(lab.options)
  t.after(view.close)
  await assert.rejects(view.fetch(new Request('http://127.0.0.1/')))
  await assert.rejects(view.fetch(request('/save', { method: 'POST' })))
  assert.deepEqual(lab.calls, [])
  const response = await view.fetch(
    request('/health?x=15', {
      headers: { authorization: 'Bearer no', cookie: 'no=1' },
    }),
  )
  assert.equal(await response.text(), 'test')
  assert.equal(response.headers.get('set-cookie'), null)
  assert.equal(response.headers.get('content-type'), 'text/plain')
  assert.deepEqual(lab.calls, [host + ':' + port + '/tcp'])
  assert.match(lab.written(), /^GET \/health\?x=15 HTTP\/1\.1/)
  assert.doesNotMatch(lab.written(), /cookie|authorization/i)
  view.close()
  await view.closed
  assert.equal(lab.closed(), 1)
  await assert.rejects(view.fetch(request('/')))
})

test('loss of mesh authorization interrupts active transfers and rejects later calls', async (t) => {
  const lab = fixture('HTTP/1.1 200 OK\r\nContent-Length: 128\r\n\r\n1')
  const view = pairPrivateService(lab.options)
  t.after(view.close)
  const response = await view.fetch(request('/stream'))
  const reader = response.body!.getReader()
  assert.equal((await reader.read()).value?.[0], 49)
  lab.drop()
  await view.closed
  await assert.rejects(reader.read())
  await assert.rejects(view.fetch(request('/')))
  assert.equal(lab.calls.length, 1)
  assert.equal(lab.closed(), 1)
})

test('private connections refuse non-private destinations, unsynced peers, redirects and stale grants', async (t) => {
  const lab = fixture(
    'HTTP/1.1 302 Found\r\nLocation: http://example.invalid\r\nContent-Length: 0\r\n\r\n',
  )
  for (const endpoint of [
    'localhost',
    'example.invalid',
    '127.0.0.1',
    '169.254.1.1',
    '1.1.1.1',
  ]) {
    assert.throws(() =>
      pairPrivateService({
        ...lab.options,
        host: endpoint,
        client: { ...lab.options.client, allows: () => true },
      }),
    )
  }
  assert.throws(() =>
    pairPrivateService({ ...lab.options, expiresAt: Date.now() - 1 }),
  )
  const offline = pairPrivateService({
    ...lab.options,
    client: {
      ...lab.options.client,
      async status() {
        return { management: false, synced: false }
      },
    },
  })
  t.after(offline.close)
  await assert.rejects(offline.fetch(request('/')))
  assert.deepEqual(lab.calls, [])
  const view = pairPrivateService(lab.options)
  t.after(view.close)
  await assert.rejects(view.fetch(request('/')))
  assert.equal(lab.calls.length, 1)
})

test(
  'a late mesh status check cannot outlive revocation or open a socket',
  { timeout: 1000 },
  async (t) => {
    const lab = fixture()
    const status = Promise.withResolvers<{
      management: boolean
      synced: boolean
    }>()
    const began = Promise.withResolvers<void>()
    const service = pairPrivateService({
      ...lab.options,
      client: {
        ...lab.options.client,
        status() {
          began.resolve()
          return status.promise
        },
      },
    })
    t.after(service.close)
    const response = service.fetch(request('/query'))
    await began.promise
    service.close()
    await assert.rejects(response)
    status.resolve({ management: true, synced: true })
    await Promise.resolve()
    assert.equal(lab.calls.length, 0)
  },
)

test(
  'an unread private response keeps its slot until it is cancelled',
  { timeout: 5000 },
  async (t) => {
    const lab = fixture()
    const view = pairPrivateService(lab.options)
    t.after(view.close)
    const send = () => view.fetch(request('/notes'))
    const open = await Promise.all([send(), send(), send(), send()])
    const waiting = [send(), send()]
    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(lab.calls.length, 4)
    await open[0]!.body!.cancel()
    assert.equal(await (await waiting[0]!).text(), 'test')
    assert.equal(await (await waiting[1]!).text(), 'test')
    assert.equal(lab.calls.length, 6)
    const late = [send(), send()]
    const queued = late[1]!
    await late[0]
    view.close()
    await assert.rejects(queued)
    assert.equal(lab.calls.length, 7)
  },
)
