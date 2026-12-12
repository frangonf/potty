import { test } from 'node:test'
import assert from 'node:assert/strict'
import { destination, allowUpgrade, hosts } from '../packaging/internet.mjs'
import { guestOptions } from '../packages/session/options.mjs'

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
  const { internetBackend } = await import('../packages/session/internet.mjs')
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
