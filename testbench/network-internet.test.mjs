import { test } from 'node:test'
import assert from 'node:assert/strict'
import { destination, allowUpgrade, hosts } from '../packaging/internet.mjs'
import { guestOptions } from '../dist/runtime/packages/session/options.mjs'

test('only allowlisted guest TLS can select a resolved public IP on port 443', async () => {
  const good = {
    protocol: 'tls',
    transport: 'tcp',
    name: 'dl-cdn.alpinelinux.org',
    port: 443,
  }
  const lookup = async () => [{ address: '1.1.1.1' }]
  assert.deepEqual(await destination(good, lookup), {
    host: '1.1.1.1',
    port: 443,
  })
  for (const change of [
    { protocol: 'http' },
    { port: 22 },
    { transport: 'udp' },
    { name: 'random.test' },
    { name: undefined },
    { name: '127.0.0.1' },
  ]) {
    assert.equal(
      await destination({ ...good, ...change }, () =>
        assert.fail('unexpected lookup'),
      ),
      false,
    )
  }
  for (const address of [
    '127.0.0.1',
    '10.1.2.3',
    '169.254.169.254',
    '100.64.0.5',
    '192.168.3.4',
    '172.31.0.1',
    '::1',
    '224.1.1.1',
    '0.0.0.0',
  ]) {
    assert.equal(await destination(good, async () => [{ address }]), false)
  }
})
test('preview only accepts the matching workspace origin and relay route', () => {
  const origin = 'http://127.0.0.1:5180'
  const req = { url: '/internet', headers: { host: '127.0.0.1:5180', origin } }
  assert.ok(allowUpgrade(req, origin))
  assert.ok(!allowUpgrade({ ...req, url: '/internet?host=private' }, origin))
  for (const h of [
    { origin: 'null' },
    { host: 'example.com' },
    { origin: 'https://example.com' },
  ])
    assert.ok(
      !allowUpgrade({ ...req, headers: { ...req.headers, ...h } }, origin),
    )
  const internet = { hosts }
  assert.ok(guestOptions({ internet }, origin).internet)
  assert.throws(() => guestOptions({ internet, network: {} }, origin))
  assert.throws(() => guestOptions({ internet, proxy: {} }, origin))
  assert.throws(() => guestOptions({ internet: { hosts: ['*'] } }, origin))
})

test('browser lookup stays local and refuses unknown names without contacting the host', async () => {
  const { internetBackend } =
    await import('../dist/runtime/packages/session/internet.mjs')
  const backend = internetBackend(['dl-cdn.alpinelinux.org'])
  assert.deepEqual(await backend.lookup('DL-CDN.ALPINELINUX.ORG.'), [
    '198.18.0.1',
  ])
  await assert.rejects(backend.lookup('private.test'), { code: 'ENOTFOUND' })
  assert.throws(() => backend.connect({ host: '127.0.0.1', port: 443 }, {}))
  assert.throws(() =>
    backend.connect({ host: 'dl-cdn.alpinelinux.org', port: 22 }, {}),
  )
  backend.close()
})

test('LAN preview only accepts peers on the selected private interface subnet', async () => {
  const { lanPeers } = await import('../packaging/internet.mjs')
  const nic = (address) => ({
    eth0: [{ address, family: 'IPv4', internal: false, cidr: address + '/24' }],
  })
  const allow = lanPeers('192.168.8.15', nic('192.168.8.15'))
  assert.ok(allow('192.168.8.56'))
  for (const ip of [
    '192.168.9.56',
    '10.1.1.2',
    '100.64.1.2',
    '8.8.8.8',
    '::1',
    undefined,
  ])
    assert.ok(!allow(ip))
  for (const ip of [
    '0.0.0.0',
    '127.0.0.1',
    '169.254.1.2',
    '1.1.1.1',
    '172.32.0.1',
    '::',
  ])
    assert.throws(() => lanPeers(ip, nic(ip)))
  assert.throws(() => lanPeers('192.168.8.20', nic('192.168.8.15')))
  assert.ok(lanPeers('172.16.0.2', nic('172.16.0.2'))('172.16.0.3'))
})

test('guest echo checks map synthetic addresses back to listed names and fail closed', async () => {
  const { internetBackend } =
    await import('../dist/runtime/packages/session/internet.mjs')
  const calls = []
  const backend = internetBackend(['github.com'], async (url, options) => {
    calls.push([
      url,
      options.method,
      options.headers['X-Potty-Ping'],
      options.credentials,
      options.redirect,
    ])
    if (calls.length === 3) throw Error('offline')
    return new Response(null, { status: calls.length === 1 ? 204 : 502 })
  })
  const [address] = await backend.lookup('github.com')
  for (const invalid of ['127.0.0.1', '198.18.0.2', 'github.com', '1.1.1.1'])
    assert.equal(await backend.ping(invalid, 3000), false)
  assert.equal(await backend.ping(address, 3000), true)
  assert.deepEqual(calls, [
    ['/internet/ping', 'POST', 'github.com', 'omit', 'error'],
  ])
  assert.equal(await backend.ping(address, 3000), false)
  assert.equal(await backend.ping(address, 3000), false)
  backend.close()
})

test('host echo pins a public answer and rejects unlisted names, IPs, failures and excess calls', async () => {
  const { createPing } = await import('../packaging/internet.mjs')
  let count = 0
  const calls = []
  const ping = createPing({
    resolve: async (name) => {
      assert.equal(name, 'github.com')
      return [{ address: ++count === 2 ? '10.10.10.1' : '4.163.8.144' }]
    },
    echo: async (ip, signal) => {
      assert.ok(!signal.aborted)
      calls.push(ip)
      if (calls.length === 2) throw Error('ping missing')
      return calls.length === 1
    },
  })
  for (const host of [
    '127.0.0.1',
    'github.com/',
    'blocked.test',
    '4.163.8.144',
    undefined,
  ])
    assert.equal(await ping(host), false)
  assert.equal(count, 0)
  assert.equal(await ping('github.com'), true)
  for (let n = 0; n < 6; n++) assert.equal(await ping('github.com'), false)
  assert.equal(count, 4)
  assert.deepEqual(calls, Array(3).fill('4.163.8.144'))
})

test('guest disposal aborts a pending echo check', async () => {
  const { internetBackend } =
    await import('../dist/runtime/packages/session/internet.mjs')
  const backend = internetBackend(
    ['github.com'],
    async (_, opts) =>
      new Promise((resolve, reject) =>
        opts.signal.addEventListener('abort', () => reject(Error('closed'))),
      ),
  )
  const [address] = await backend.lookup('github.com')
  const check = backend.ping(address, 3000)
  backend.close()
  assert.equal(await check, false)
})

test(
  'Unkernel replies to a Linux ping only when the host confirms the echo',
  { timeout: 30000 },
  async () => {
    const { createKernel, policyBackend } = await import('unkernel')
    const { internetBackend } =
      await import('../dist/runtime/packages/session/internet.mjs')
    const seen = []
    const backend = internetBackend(['github.com'], async (_, opts) => {
      seen.push(opts.headers['X-Potty-Ping'])
      return new Response(null, { status: seen.length === 1 ? 204 : 502 })
    })
    const vm = await createKernel({
      worker: false,
      memoryMiB: 384,
      net: policyBackend(backend, () => false),
    })
    try {
      for (const code of [0, 1]) {
        const r = await vm.exec('busybox', [
          'ping',
          '-c',
          '1',
          '-W',
          '1',
          'github.com',
        ])
        assert.equal(r.exitCode, code, r.stderr + r.stdout)
      }
      assert.deepEqual(seen, ['github.com', 'github.com'])
    } finally {
      vm.stop()
    }
  },
)
