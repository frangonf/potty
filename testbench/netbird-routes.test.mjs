import test from 'node:test'
import assert from 'node:assert/strict'
import { bindPeer } from '../dist/runtime/packages/netbird/network.mjs'
import { enrollmentOptions } from '../dist/runtime/packages/netbird/options.mjs'

const exit = { dns: '203.0.113.53' }
const state = {
  management: true,
  synced: true,
  name: 'peer.mesh.example',
  exitIP: '100.99.0.2',
  exitID: 'a',
  exits: ['a', 'b'],
}
const config = (privateDNS) =>
  enrollmentOptions({ deviceLogin: true, privateDNS }, 'https://client.test')
test('Private DNS selects the most specific zone and never retries a private query publicly', async () => {
  const broad = { suffix: 'Example.Org.', dns: '100.90.0.5' }
  const narrow = { suffix: 'dev.example.org', dns: '192.168.3.8' }
  const { privateDNS } = config([broad, narrow])
  for (const rule of [
    { ...broad, dns: '10.0.2.2' },
    { ...broad, dns: '1.1.1.1' },
    { ...broad, suffix: 'bad..example' },
    broad,
  ])
    assert.throws(() => config([broad, rule]))
  const queries = []
  const peer = bindPeer(
    {
      async status() {
        return state
      },
      async lookup(name) {
        return name === 'peer.example.org' ? '100.99.0.8' : ''
      },
      async resolve(name, dns) {
        queries.push(dns)
        if (name.startsWith('missing')) throw Error()
        if (name.startsWith('public') || dns === exit.dns) return '203.0.113.1'
        return '10.1.2.3'
      },
    },
    exit,
    privateDNS,
  )
  assert.deepEqual(await peer.lookup('PEER.example.org.'), ['100.99.0.8'])
  assert.deepEqual(await peer.lookup('dev.example.org'), ['10.1.2.3'])
  await peer.lookup('x.example.org')
  await assert.rejects(peer.lookup('missing.dev.example.org'), {
    code: 'DNS_FAILED',
  })
  await assert.rejects(peer.lookup('public.example.org'), { code: 'ENOTFOUND' })
  await peer.lookup('anotherexample.org')
  assert.deepEqual(queries, [
    narrow.dns,
    broad.dns,
    narrow.dns,
    broad.dns,
    exit.dns,
  ])
})
test('Switching exits invalidates active and pending public sockets and preserves private ones', async () => {
  const old = Promise.withResolvers(),
    changed = Promise.withResolvers()
  const closed = []
  const client = {
    async status() {
      return state
    },
    async dial(_, host, port) {
      if (port === 80) await old.promise
      return { close: () => closed.push(port) }
    },
    async selectExit(id) {
      if (id === 'b') await changed.promise
    },
  }
  const peer = bindPeer(client, exit)
  const dial = (port) => peer.dial({ host: '203.0.113.42', port })
  await peer.dial({ host: '192.168.42.1', port: 22 })
  await dial(443)
  const pending = dial(80)
  await new Promise((resolve) => setImmediate(resolve))
  const changing = peer.selectExit('b')
  await assert.rejects(peer.selectExit(null), { code: 'BUSY' })
  await assert.rejects(dial(23), { code: 'NO_ROUTE' })
  old.resolve()
  await assert.rejects(pending, { code: 'CANCELLED' })
  changed.resolve()
  await changing
  assert.deepEqual(closed, [443, 80])
  await assert.rejects(dial(23), { code: 'NO_ROUTE' })
  await peer.selectExit('a')
  await dial(55)
  await peer.selectExit(null)
  await assert.rejects(dial(23), { code: 'NO_ROUTE' })
  assert.deepEqual(closed, [443, 80, 55])
  await assert.rejects(bindPeer(client).selectExit('a'), { code: 'DENIED' })
})
