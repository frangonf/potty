// Public HTTPS is a separate, opt-in capability. All names, DNS replies,
// response bytes and reviewer identities here are synthetic. No external I/O.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  prepareInternet,
  type InternetLookup,
} from '../services/review-gateway/internet.ts'
import { validatePolicy } from '../services/review-gateway/policy.ts'
import { createReviewGateway } from '../services/review-gateway/server.ts'

const origin = 'https://reviews.site.invalid'
const first = '93.184.216.34'
const second = '93.184.216.35'
const domain = 'asset.synthetic-samples.org'
const resolver = '93.184.216.36'
const config = {
  resolver,
  excludeNetworks: ['93.184.215.0/24', '93.184.216.37/32'],
  excludeDomains: ['managed.site.org'],
}
const rule = {
  id: 'web',
  review: '1'.repeat(64),
  users: ['reviewer'],
  service: 'egress',
  target: { kind: 'internet' },
  path: '/https',
  ttlSeconds: 120,
  allowWrites: false,
  maxCalls: 16,
  maxActive: 2,
  maxUpload: 1,
  maxDownload: 4096,
  timeoutMs: 5000,
}
const policy = { version: 1, origin, services: [rule] }
const request = (host: string, init?: RequestInit) =>
  new Request('http://localhost/https/' + host, init)

function fixture(lookup: InternetLookup = async () => [first]) {
  const dials: string[] = []
  const names: string[] = []
  const enable = prepareInternet(
    config,
    origin,
    async (server, name, signal) => {
      assert.equal(server, resolver)
      names.push(name)
      return lookup(server, name, signal)
    },
  )
  const create = () =>
    enable(async (target, input) => {
      assert.equal(target.kind, 'https')
      assert.equal(target.port, 443)
      assert.equal(input.credentials, 'omit')
      assert.equal(input.redirect, 'error')
      assert.deepEqual([...input.headers], [])
      assert.equal(input.body, null)
      dials.push(
        [target.address, target.hostname, input.method, input.url].join(' '),
      )
      return new Response(input.method === 'HEAD' ? null : 'ok')
    })
  return { dials, names, create, send: create() }
}

test('internet requires a dedicated, separately enabled gateway and short read-only grants', () => {
  assert.equal(validatePolicy(policy).services[0]!.target.kind, 'internet')
  const base = {
    policy,
    proxyKey: 'a'.repeat(64),
    expires: () => Date.now() + 60000,
  }
  assert.throws(() => createReviewGateway(base), /internet/i)
  assert.throws(
    () =>
      createReviewGateway({
        ...base,
        internet: { config },
        overlay: { device: 'never', address: '100.100.10.1' },
      }),
    /internet/i,
  )
  for (const field of [
    { service: 'api' },
    { target: { kind: 'internet', hostname: domain } },
    { allowWrites: true },
    { path: '/' },
    { ttlSeconds: 181 },
    { maxUpload: 10 },
    { maxActive: 3 },
    { maxCalls: 65 },
    { maxDownload: 8 * 1024 * 1024 + 1 },
    { timeoutMs: 15001 },
  ])
    assert.throws(
      () => validatePolicy({ ...policy, services: [{ ...rule, ...field }] }),
      Error,
      JSON.stringify(field),
    )
  for (const fields of [
    { resolver: '127.0.0.1' },
    { resolver: 'resolver.' + domain },
    { resolver: '::1' },
    { token: 'no' },
    { excludeNetworks: undefined },
    { excludeNetworks: ['10.0.2.1/22'] },
    { excludeNetworks: ['1.2.3.4/33'] },
    { excludeNetworks: ['1.2.3.4'] },
    { excludeNetworks: ['1.2.3.4/032'] },
    { excludeDomains: undefined },
    { excludeDomains: ['.bad.net'] },
    { excludeDomains: ['MiXeD'] },
  ])
    assert.throws(
      () => prepareInternet({ ...config, ...fields }, origin),
      Error,
      JSON.stringify(fields),
    )
})

test('the HTTPS profile strips all headers, pins each name once per grant and carries only canonical paths', async () => {
  let turn = 0
  const lab = fixture(async () => (++turn === 1 ? [first, second] : [second]))
  assert.equal(
    await (
      await lab.send(
        request(domain + '/item/foo.json?v=1', {
          headers: {
            authorization: 'never',
            cookie: 'no',
            origin: 'no',
            'content-type': 'custom',
          },
        }),
      )
    ).text(),
    'ok',
  )
  await lab.send(request(domain, { method: 'HEAD' }))
  await lab.create()(request(domain + '/new'))
  assert.deepEqual(lab.names, [domain + '.', domain + '.'])
  assert.deepEqual(lab.dials, [
    first + ' ' + domain + ' GET http://localhost/item/foo.json?v=1',
    first + ' ' + domain + ' HEAD http://localhost/',
    second + ' ' + domain + ' GET http://localhost/new',
  ])
})

test('bad hosts, methods, local aliases and excluded domains never resolve', async () => {
  const lab = fixture()
  for (const name of [
    '',
    'a',
    'localhost',
    'localhost.localdomain',
    'local.test',
    'test.local',
    'x.lan',
    'y.arpa',
    'member.internal',
    'host.onion',
    'name.invalid',
    'example.org',
    'sub.example.net',
    'other.MiXeD.org',
    '127.0.0.1',
    '0177.1',
    '0x7f000001',
    '[::1]',
    'x@' + domain,
    domain + ':443',
    domain + '.',
    domain + '/%23',
    domain + '/a//b',
    domain + '?token=a%2Fb',
    'managed.site.org',
    'nested.managed.site.org',
    'a'.repeat(64) + '.net',
  ]) {
    await assert.rejects(lab.send(request(name)), Error, name)
  }
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'])
    await assert.rejects(lab.send(request(domain, { method })))
  await assert.rejects(lab.send(new Request('https://a.org/https/' + domain)))
  await assert.rejects(lab.send(new Request('http://localhost/api/' + domain)))
  assert.deepEqual(lab.names, [])
  assert.deepEqual(lab.dials, [])
})

test('one unsuitable resolution rejects the entire reply, including mixed answers and operator subnets', async () => {
  for (const answers of [
    [],
    [first, '127.0.0.1'],
    ['100.99.0.2'],
    ['10.0.0.1'],
    ['192.168.10.2'],
    ['169.254.169.254'],
    ['168.63.129.16'],
    ['192.0.0.9'],
    ['192.175.48.1'],
    ['192.88.99.2'],
    ['192.31.196.88'],
    ['93.184.215.8'],
    ['93.184.216.37'],
    [resolver],
    ['0.0.0.0'],
    ['01.2.3.4'],
    ['::ffff:127.0.0.1'],
    [...Array<string>(33).fill(first)],
  ]) {
    const lab = fixture(async () => answers)
    await assert.rejects(lab.send(request(domain)), Error, answers.join(','))
    assert.equal(lab.dials.length, 0)
  }
})

test('DNS is bounded to eight distinct names per grant, coalesces in-flight requests and rejects late resolutions', async () => {
  const pending = Promise.withResolvers<string[]>()
  const signals: AbortSignal[] = []
  const lab = fixture(async (_server, _name, signal) => {
    signals.push(signal)
    return pending.promise
  })
  const owner = new AbortController()
  const tasks = [
    lab.send(request(domain, { signal: owner.signal })),
    lab.send(request(domain)),
  ]
  owner.abort()
  assert.equal(signals.length, 1)
  assert(signals[0]!.aborted)
  pending.resolve([first])
  for (const task of tasks) await assert.rejects(task)
  assert.deepEqual(lab.dials, [])
  for (let n = 0; n < 7; n++) await lab.send(request('host' + n + '.' + domain))
  await assert.rejects(lab.send(request('last.' + domain)))
  assert.equal(lab.names.length, 8)
  assert.equal(lab.dials.length, 7)
})

test('a failed lookup can be retried within the same name, while a rejected answer stays rejected', async () => {
  let attempts = 0
  const lab = fixture(async () => {
    if (++attempts === 1) throw Error('SERVFAIL')
    return [first]
  })
  await assert.rejects(lab.send(request(domain)))
  for (let n = 0; n < 2; n++)
    assert.equal(await (await lab.send(request(domain))).text(), 'ok')
  assert.equal(attempts, 2)
  const failing = fixture(async () => {
    throw Error('SERVFAIL')
  })
  for (let n = 0; n < 8; n++)
    await assert.rejects(failing.send(request('host' + n + '.' + domain)))
  await assert.rejects(failing.send(request('last.' + domain)))
  assert.equal(failing.names.length, 8)
  await assert.rejects(failing.send(request('host0.' + domain)))
  assert.equal(failing.names.length, 9)
  let answers = 0
  const rejected = fixture(async () => (answers++ ? [first] : ['10.0.0.1']))
  await assert.rejects(rejected.send(request(domain)))
  await assert.rejects(rejected.send(request(domain)))
  assert.equal(answers, 1)
})
