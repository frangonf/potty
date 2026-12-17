import test from 'node:test'
import assert from 'node:assert/strict'
import { guestOptions } from '../dist/runtime/packages/session/options.mjs'
import { netbirdBackend as adapt } from '../dist/runtime/packages/unkernel-netbird/index.mjs'
import { bindPeer } from '../dist/runtime/packages/netbird/network.mjs'
function netbirdBackend(raw, exitNode) {
  return adapt(bindPeer(raw, exitNode), { owned: true })
}

const origin = 'https://potty.test'
const setupKey = '00000000-0000-4000-8000-000000000000'
const netbird = { setupKey }
const addr = { host: '100.99.0.2', port: 22 }
const tick = () => new Promise((resolve) => setImmediate(resolve))

test('NetBird requires one explicit, secure network and strips extra options', () => {
  const parse = (opts, site = origin) =>
    guestOptions({ netbird, ...opts }, site).netbird
  assert.deepEqual(parse({ netbird: { ...netbird, foo: 'bar' } }), {
    setupKey,
    managementURL: 'https://api.netbird.io',
  })
  assert.equal(
    parse(
      { netbird: { setupKey, managementURL: 'https://vpn.test:8443/' } },
      'http://127.0.0.1:8080',
    ).managementURL,
    'https://vpn.test:8443',
  )
  for (const managementURL of [
    'http://vpn.test',
    'https://a@b.test',
    'https://vpn.test/login',
    'https://vpn.test/?key',
    'https://vpn.test/#bad',
    'file:///tmp',
    '',
  ])
    assert.throws(() => parse({ netbird: { setupKey, managementURL } }))
  assert.throws(() => parse({}, 'http://192.168.1.1'))
  assert.throws(() => parse({ netbird: { setupKey: 'bearer' } }))
  for (const key of ['internet', 'proxy', 'network'])
    assert.throws(() => parse({ [key]: {} }), /single network/)
})

test('The NetBird workspace can pin a same-origin Linux image without changing URL-only guests', () => {
  const sha256 = 'a'.repeat(64)
  const parse = (distro) => guestOptions({ netbird, distro }, origin).distro
  assert.equal(parse('/disk'), origin + '/disk')
  assert.deepEqual(parse({ url: '/disk', sha256, unknown: true }), {
    url: origin + '/disk',
    sha256,
  })
  for (const invalid of [
    { url: 'https://remote.test/disk', sha256 },
    { url: '/disk', sha256: 'abc' },
    { url: '/disk' },
    { sha256 },
    null,
  ])
    assert.throws(() => parse(invalid))
})

test('NetBird only sends private IPv4 to its peer and resolves exact peer names', async () => {
  const calls = []
  const net = netbirdBackend({
    lookup: async (name) => (name === 'demo.test' ? addr.host : '8.8.8.8'),
    ping: async (ip) => calls.push(ip) > 0,
    stop() {},
  })
  assert.deepEqual(await net.lookup('Demo.Test.'), [addr.host])
  await assert.rejects(net.lookup('example.com'), { code: 'ENOTFOUND' })
  for (const host of [
    '127.0.0.1',
    '10.0.2.2',
    '8.8.8.8',
    '100.128.1.1',
    '169.254.169.254',
    '1.2.3.4',
    '::1',
    'demo.test',
    '10.1.0.256',
    '172.32.0.1',
    '192.168.001.2',
  ]) {
    assert.throws(() => net.connect({ ...addr, host }, {}))
    assert.throws(() => net.udp({ ...addr, host }, {}))
    assert.equal(await net.ping(host, 500), false)
  }
  for (const host of [addr.host, '10.1.2.3', '172.31.0.10', '192.168.0.7'])
    assert.equal(await net.ping(host, 500), true)
  assert.equal(calls.length, 4)
  net.close()
  assert.throws(() => net.connect(addr, {}))
  assert.equal(await net.ping(addr.host, 500), false)
})

test('closing a borrowed backend releases only that guest', async () => {
  const counts = { dial: 0, close: 0, stop: 0 }
  const peer = bindPeer({
    async dial() {
      counts.dial++
      return {
        read: async () => null,
        close() {
          counts.close++
        },
      }
    },
    async stop() {
      counts.stop++
    },
  })
  const a = adapt(peer),
    b = adapt(peer)
  a.udp(addr, { onClose() {} })
  await tick()
  await a.close()
  assert.throws(() => a.udp(addr, {}))
  b.udp(addr, { onClose() {} })
  await tick()
  await b.close()
  assert.deepEqual(counts, { dial: 2, close: 2, stop: 0 })
  await peer.close()
  assert.equal(counts.stop, 1)
})

test('NetBird TCP preserves write order, drain, pause, FIN and final data', async () => {
  const log = []
  const reads = [Uint8Array.of(42), null]
  let unblock
  const first = new Promise((resolve) => {
    unblock = resolve
  })
  const net = netbirdBackend({
    async dial(proto, host, port) {
      assert.deepEqual([proto, host, port], ['tcp4', addr.host, 22])
      return {
        read: async () => reads.shift(),
        async write(b) {
          log.push(b[0])
          await first
        },
        async end() {
          log.push('fin')
        },
        close() {
          log.push('closed')
        },
      }
    },
  })
  const flow = net.connect(addr, {
    onConnect() {
      log.push('open')
    },
    onData(b) {
      log.push(b[0])
    },
    onDrain() {
      log.push('drain')
    },
    onEnd() {
      log.push('eof')
    },
    onClose(err) {
      log.push(err)
    },
  })
  flow.pause()
  const b = Uint8Array.of(1)
  flow.write(b)
  b[0] = 2
  flow.write(b)
  flow.end()
  await tick()
  assert.deepEqual(log, ['open', 1])
  assert.equal(flow.buffered, 2)
  unblock()
  await tick()
  assert.equal(flow.buffered, 0)
  assert.deepEqual(log, ['open', 1, 'drain', 2, 'drain', 'fin'])
  flow.resume()
  await tick()
  assert.deepEqual(log.slice(-4), [42, 'eof', 'closed', null])
})

test('NetBird closes a pending dial without late callbacks and bounds writes', async () => {
  let finish
  const dial = new Promise((resolve) => {
    finish = resolve
  })
  const log = []
  const net = netbirdBackend({
    dial: () => dial,
    stop() {
      log.push('stop')
    },
  })
  const events = {
    onConnect() {
      log.push('unexpected')
    },
    onClose(e) {
      log.push(e.message)
    },
  }
  const a = net.connect(addr, events)
  a.destroy()
  const b = net.connect(addr, events)
  b.write(new Uint8Array(2 * 1024 * 1024 + 1))
  assert.equal(log.length, 1)
  net.close()
  net.close()
  finish({
    close() {
      log.push('close')
    },
  })
  await tick()
  assert.deepEqual(log.slice(1), ['stop', 'close', 'close'])
})

test('UDP retains datagram boundaries and hides transport errors', async () => {
  const log = []
  let receive
  const net = netbirdBackend({
    async dial(proto) {
      assert.equal(proto, 'udp4')
      return {
        read: () =>
          new Promise((resolve) => {
            receive = resolve
          }),
        async write(b) {
          log.push([...b])
        },
        close() {
          log.push('closed')
        },
      }
    },
  })
  const u = net.udp(addr, {
    onMessage: (b) => log.push([...b]),
    onClose: (e) => log.push(e),
  })
  u.send(Uint8Array.of(1, 2))
  u.send(Uint8Array.of(3))
  await tick()
  receive(Uint8Array.of(4, 5))
  await tick()
  u.close()
  assert.deepEqual(log, [[1, 2], [3], [4, 5], 'closed'])
  const failed = netbirdBackend({
    async dial() {
      throw Error(setupKey)
    },
  })
  failed.connect(addr, { onClose: (e) => log.push(e.message) })
  await tick()
  assert.equal(log.at(-1), 'NetBird connection failed')
})

test('NetBird reports the overlay identity and last ping without exporting peer secrets', async () => {
  const sample = {
    name: 'potty-test',
    ip: '100.99.0.1',
    management: true,
    signal: true,
    synced: true,
    peers: 1,
    connected: 1,
  }
  const calls = []
  const net = netbirdBackend({
    async status(target) {
      calls.push(target)
      return {
        ...sample,
        targetState: target === addr.host ? 'Connected' : 'Absent',
        setupKey,
        peerList: [setupKey],
      }
    },
    async ping(ip) {
      return ip === addr.host
    },
    stop() {},
  })
  assert.deepEqual(await net.status(), { ...sample, ping: null })
  assert.equal(await net.ping(addr.host, 3000), true)
  assert.deepEqual((await net.status()).ping, {
    ip: addr.host,
    result: 'reply',
    state: 'Connected',
  })
  assert.equal(await net.ping('100.99.0.3', 3000), false)
  assert.deepEqual((await net.status()).ping, {
    ip: '100.99.0.3',
    result: 'unanswered',
    state: 'Absent',
  })
  assert.deepEqual(calls, ['', addr.host, '100.99.0.3'])
  net.close()
  await assert.rejects(net.status())
})

test('Out of order ping results never replace the more recent peer', async () => {
  const first = Promise.withResolvers()
  const net = netbirdBackend({
    async status() {
      return { targetState: 'Idle' }
    },
    ping: (ip) => (ip === addr.host ? first.promise : Promise.resolve(false)),
  })
  const old = net.ping(addr.host, 3000)
  assert.equal((await net.status()).ping.result, 'waiting')
  await net.ping('100.99.0.4', 3000)
  first.resolve(true)
  await old
  assert.deepEqual((await net.status()).ping, {
    ip: '100.99.0.4',
    result: 'unanswered',
    state: 'Idle',
  })
})

test('Exit access requires an explicit public IPv4 resolver', () => {
  const parse = (exitNode) =>
    guestOptions({ netbird: { setupKey, exitNode } }, origin).netbird.exitNode
  assert.deepEqual(parse({ dns: '1.1.1.1', ignored: true }), { dns: '1.1.1.1' })
  for (const invalid of [
    true,
    null,
    {},
    ...[
      '127.0.0.1',
      '10.0.2.3',
      '100.70.0.2',
      '169.254.169.254',
      '1.1.1.1:53',
      'provider.example',
      '::1',
    ].map((dns) => ({ dns })),
  ])
    assert.throws(() => parse(invalid), /resolver/)
})

test('Only an active NetBird default route can carry public traffic and DNS', async () => {
  const calls = []
  let exitIP = ''
  const peer = {
    status: async () => ({
      exitIP,
      name: 'potty.mesh.example',
      management: true,
      synced: true,
    }),
    lookup: async (name) => (name === 'server.mesh.example' ? addr.host : ''),
    async resolve(name, dns) {
      calls.push([name, dns])
      return name === 'public.example' ? '203.0.113.42' : addr.host
    },
    async ping(ip) {
      calls.push(ip)
      return true
    },
    async dial(proto, ip) {
      calls.push([proto, ip])
      throw Error('test')
    },
    stop() {},
  }
  const exitNode = { dns: '203.0.113.53' }
  const net = netbirdBackend(peer, exitNode)
  const dest = { host: '203.0.113.42', port: 443 }
  assert.equal((await net.status()).exitNode.ip, null)
  assert.equal(await net.ping(dest.host, 500), false)
  await assert.rejects(net.lookup('public.example'), { code: 'NO_ROUTE' })
  const errors = []
  const events = { onClose: (error) => errors.push(error.message) }
  net.connect(dest, events)
  await tick()
  assert.equal(errors.length, 1)
  assert.deepEqual(calls, [])
  exitIP = addr.host
  assert.deepEqual((await net.status()).exitNode, {
    ip: addr.host,
    dns: exitNode.dns,
  })
  const restricted = netbirdBackend(peer)
  assert.equal(await restricted.ping(dest.host, 500), false)
  await assert.rejects(restricted.lookup('public.example'), {
    code: 'ENOTFOUND',
  })
  for (const name of [
    'no.mesh.example',
    'unknown.netbird.cloud',
    'intranet',
    'x.local',
    'foo.internal',
    '1.2.3.4',
    'bad../name',
  ])
    await assert.rejects(net.lookup(name), { code: 'ENOTFOUND' })
  for (const host of [
    '0.0.0.0',
    '127.0.0.1',
    '10.0.2.2',
    '169.254.169.254',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '1.2.3.04',
  ]) {
    assert.throws(() => net.udp({ ...addr, host }, events))
    assert.equal(await net.ping(host, 500), false)
  }
  assert.deepEqual(await net.lookup('server.mesh.example'), [addr.host])
  assert.deepEqual(calls, [])
  assert.deepEqual(await net.lookup('Public.Example.'), [dest.host])
  await assert.rejects(net.lookup('rebind.example'), { code: 'ENOTFOUND' })
  assert.equal(await net.ping(dest.host, 500), true)
  net.connect(dest, events)
  net.udp(dest, events)
  await tick()
  assert.deepEqual(calls, [
    ['public.example', exitNode.dns],
    ['rebind.example', exitNode.dns],
    dest.host,
    ['tcp4', dest.host],
    ['udp4', dest.host],
  ])
  exitIP = ''
  assert.equal((await net.status()).exitNode.ip, null)
  assert.equal(await net.ping(dest.host, 500), false)
  await assert.rejects(net.lookup('public.example'), { code: 'NO_ROUTE' })
  assert.equal(calls.length, 5)
  net.close()
})
