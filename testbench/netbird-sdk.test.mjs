import test from 'node:test'
import assert from 'node:assert/strict'
import { bindPeer } from '../dist/runtime/packages/netbird/network.mjs'
import {
  createNetbird,
  NetbirdError,
} from '../dist/runtime/packages/netbird/index.mjs'

test('standalone peer rejects an untrusted asset origin before worker creation', () => {
  assert.throws(
    () =>
      createNetbird({
        assets: 'https://remote.test/',
        setupKey: '00000000-0000-4000-8000-000000000001',
      }),
    NetbirdError,
  )
})

test('socket client owns its sockets and supports hostnames without Unkernel', async () => {
  const log = []
  const peer = bindPeer({
    async lookup(name) {
      assert.equal(name, 'peer.test')
      return '100.80.1.1'
    },
    async dial(...addr) {
      log.push(addr)
      return {
        close() {
          log.push('closed')
        },
        async read() {
          return null
        },
      }
    },
    async stop() {
      log.push('stopped')
    },
  })
  const sock = await peer.dial({ host: 'peer.test', port: 8080 })
  assert.equal(await sock.read(), null)
  await peer.close()
  sock.close()
  await peer.close()
  assert.deepEqual(log, [['tcp4', '100.80.1.1', 8080], 'closed', 'stopped'])
  await assert.rejects(peer.dial({ host: '100.80.1.1', port: 22 }), {
    code: 'CLOSED',
  })
})

test('temporary failures do not become permanent DNS negatives', async () => {
  const peer = bindPeer(
    {
      async status() {
        return {
          synced: true,
          management: true,
          exitIP: '100.100.0.2',
          name: 'test.netbird.cloud',
        }
      },
      async lookup() {
        return ''
      },
      async resolve() {
        throw Error('SECRET')
      },
    },
    { dns: '1.1.1.1' },
  )
  await assert.rejects(peer.lookup('public.example'), {
    code: 'DNS_FAILED',
    message: 'NetBird DNS unavailable',
  })
  await assert.rejects(peer.lookup('unknown.netbird.cloud'), {
    code: 'ENOTFOUND',
  })
})

test('a late successful connection is closed after cancellation', async () => {
  const deferred = Promise.withResolvers()
  let closed = 0
  const peer = bindPeer({
    dial() {
      return deferred.promise
    },
  })
  const controller = new AbortController()
  const dialing = peer.dial({
    host: '10.0.0.1',
    port: 22,
    signal: controller.signal,
  })
  controller.abort()
  await assert.rejects(dialing, { code: 'CANCELLED' })
  deferred.resolve({
    close() {
      closed++
    },
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(closed, 1)
})
