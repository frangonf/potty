import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { request } from 'node:http'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { test, type TestContext } from 'node:test'
import {
  listGatewayServices,
  openGatewayService,
} from '../packages/network/src/review-gateway.ts'
import { createReviewGateway } from '../services/review-gateway/server.ts'
import { validatePolicy } from '../services/review-gateway/policy.ts'
import {
  publicTarget,
  boundOverlay,
  publicSocket,
} from '../services/review-gateway/upstream.ts'
import type { PrivateServiceOptions } from '../packages/network/src/connect-private.ts'

const key = () => randomBytes(32).toString('hex')
const review = key()
const owner = 'https://potty.invalid'
const target = { kind: 'netbird', address: '100.100.70.20', port: 8000 }
const external = {
  kind: 'https',
  hostname: 'api.example.org',
  address: '93.184.216.34',
  port: 443,
}
function policy() {
  return {
    version: 1,
    origin: owner,
    services: [
      {
        id: 'notes',
        service: 'api',
        review,
        users: ['alice', 'charles'],
        allowWrites: true,
        ttlSeconds: 60,
        path: '/api',
        target: { ...target },
        maxActive: 1,
        maxCalls: 30,
        timeoutMs: 1000,
        maxUpload: 128,
        maxDownload: 256,
      },
    ],
  }
}
const local = (path: string, init?: RequestInit) =>
  new Request('http://localhost' + path, init)
test('Administrative grants require exact public or overlay endpoints, reviewers and finite limits', () => {
  const base = policy()
  assert.equal(validatePolicy(base).services.length, 1)
  for (const field of [
    { review: 'main' },
    { users: [] },
    { users: ['*'] },
    { path: '/api/../a' },
    { path: '/api%2fother' },
    { allowWrites: 'yes' },
    { service: 'egress', allowWrites: false, target },
    { service: 'egress', allowWrites: true, target: external },
    { maxCalls: Infinity },
    { ttlSeconds: 3601 },
    { maxUpload: 0 },
    { maxActive: 0 },
    { timeoutMs: -1 },
    { secrets: {} },
    { target: { ...target, address: '127.0.0.1' } },
    { target: { ...external, address: '10.0.0.1' } },
    { target: { ...external, hostname: 'localhost' } },
    { target: { ...external, hostname: '*.example.org' } },
    { target: { ...external, hostname: 'https://example.org' } },
    { target: { ...external, port: 22 } },
  ])
    assert.throws(() =>
      validatePolicy({
        ...base,
        services: [{ ...base.services[0], ...field }],
      }),
    )
  for (const address of [
    '127.0.0.1',
    '169.254.169.254',
    '100.64.0.1',
    '192.0.0.1',
    '198.19.1.1',
    '::1',
    '0177.0.0.1',
    '203.0.113.1',
    '224.0.0.1',
    '172.31.0.1',
    '10.0.0.1',
    '198.51.100.1',
    '0.0.0.0',
  ])
    assert.equal(publicTarget(address), false, address)
  assert.equal(publicTarget(external.address), true)
  assert.throws(() => boundOverlay('wt0', '100.100.0.2', {}))
  assert.throws(() =>
    boundOverlay('wt0', '100.100.0.2', {
      wt0: [{ address: '100.100.0.2', internal: true }],
    }),
  )
  assert.equal(
    boundOverlay('wt0', '100.100.0.2', {
      wt0: [{ address: '100.100.0.2', internal: false }],
    }),
    '100.100.0.2',
  )
})

function fakePeer() {
  const targetCalls: string[] = []
  const wire: Uint8Array[] = []
  let lost: (() => void) | undefined
  const client: PrivateServiceOptions['client'] = {
    allows(ip) {
      return ip === target.address
    },
    async status() {
      return { management: true, synced: true }
    },
    onStatus(callback) {
      lost = () => callback(null)
      return () => {
        lost = undefined
      }
    },
    async dial(destination) {
      targetCalls.push(destination.host + ':' + destination.port)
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
          wire.push(bytes)
          pending.resolve(
            new TextEncoder().encode(
              'HTTP/1.1 200 OK\r\nSet-Cookie: proxy=private\r\nContent-Type: text/plain\r\nContent-Length: 4\r\n\r\ntest',
            ),
          )
        },
        async end() {
          end.resolve(null)
        },
        close() {
          pending.resolve(null)
          end.resolve(null)
        },
      }
    },
  }
  return {
    client,
    targetCalls,
    written: () => Buffer.concat(wire).toString(),
    lose: () => lost?.(),
  }
}

async function setup(
  t: TestContext,
  upstream?: (query: Request) => Promise<Response>,
  restricted = false,
  internet = false,
) {
  const rules = policy()
  if (restricted)
    Object.assign(rules.services[0]!, {
      maxCalls: 1,
      timeoutMs: 75,
      allowWrites: false,
    })
  if (upstream) Object.assign(rules.services[0]!, { target: external })
  if (internet)
    Object.assign(rules.services[0]!, {
      target: { kind: 'internet' },
      service: 'egress',
      path: '/https',
      maxUpload: 1,
      allowWrites: false,
    })
  const peer = fakePeer()
  const proxyKey = key()
  let validUntil = Date.now() + 100_000
  const gateway = createReviewGateway({
    policy: rules,
    proxyKey,
    netbird: internet ? undefined : peer.client,
    internet: internet
      ? {
          config: {
            resolver: '93.184.216.36',
            excludeNetworks: [],
            excludeDomains: [],
          },
          async lookup(_resolver, name) {
            assert.equal(name, 'asset.synthetic-samples.org.')
            return [external.address]
          },
        }
      : undefined,
    expires: (id) => (id === review ? validUntil : 0),
    https:
      upstream &&
      ((target, input) => {
        assert.deepEqual(
          target,
          internet
            ? { ...external, hostname: 'asset.synthetic-samples.org' }
            : external,
        )
        return upstream(input)
      }),
  })
  gateway.server.listen(0, '127.0.0.1')
  await once(gateway.server, 'listening')
  const address = gateway.server.address()
  assert.ok(address && typeof address !== 'string')
  const port = address.port
  t.after(() => {
    gateway.close()
    gateway.server.closeAllConnections()
  })
  let user = 'alice'
  const headers = {
    host: new URL(owner).host,
    origin: owner,
    authorization: 'Bearer ' + proxyKey,
    'sec-fetch-site': 'same-origin',
    'x-potty-reviewer': user,
    'x-potty-review': review,
  }
  let handle = ''
  async function send(url: string, init: RequestInit) {
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'same-origin')
    assert.ok(url.startsWith('/review-gateway/'))
    const response = await post(
      url,
      {
        ...headers,
        'x-potty-reviewer': user,
        ...Object.fromEntries(new Headers(init.headers)),
      },
      init,
    )
    handle = response.headers.get('x-potty-grant') ?? handle
    return response
  }
  function post(
    path: string,
    headers: Record<string, string>,
    init: RequestInit = {},
  ) {
    return new Promise<Response>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          path,
          headers,
          method: 'POST',
          signal: init.signal ?? undefined,
          agent: false,
        },
        (resp) => {
          if (path.endsWith('/open') && resp.statusCode === 200)
            return resolve(
              new Response(Readable.toWeb(resp) as ReadableStream<Uint8Array>, {
                headers: resp.headers as Record<string, string>,
              }),
            )
          const parts: Buffer[] = []
          resp.on('data', (data) => parts.push(data))
          resp.on('error', reject)
          resp.on('end', () =>
            resolve(
              new Response(
                resp.statusCode === 204 ? null : Buffer.concat(parts),
                {
                  headers: resp.headers as Record<string, string>,
                  status: resp.statusCode,
                },
              ),
            ),
          )
        },
      )
      req.on('error', reject)
      req.end(init.body ?? undefined)
    })
  }
  const options = { send }
  async function open(writes = false) {
    const offers = await listGatewayServices(review, options)
    return openGatewayService(review, offers[0]!, { send, allowWrites: writes })
  }
  return {
    headers,
    post,
    open,
    gateway,
    peer,
    options,
    actor: (id: string) => {
      user = id
    },
    expire: () => {
      validUntil = 0
    },
    handle: () => handle,
  }
}

test('Deny anonymous, forged and cross-site actions, never advertise destinations or grants to the wrong reviewer', async (t) => {
  const lab = await setup(t)
  for (const changes of [
    { authorization: '' },
    { 'x-potty-reviewer': '' },
    { 'sec-fetch-site': 'cross-site' },
    { origin: '' },
    { origin: 'https://preview.invalid' },
    { host: 'other.invalid' },
  ]) {
    const response = await lab.post('/review-gateway/list', {
      ...lab.headers,
      ...changes,
    })
    assert.equal(response.status, 403)
  }
  const list = await listGatewayServices(review, lab.options)
  assert.equal(list[0]!.kind, 'netbird')
  assert.ok(!JSON.stringify(list).includes(target.address))
  assert.ok(!JSON.stringify(list).includes('alice'))
  lab.actor('mallory')
  assert.deepEqual(await listGatewayServices(review, lab.options), [])
  await assert.rejects(openGatewayService(review, list[0]!, lab.options))
  assert.equal(lab.peer.targetCalls.length, 0)
})

test('Bound NetBird socket, isolated HTTP metadata, path scope, explicit writes and grant ownership', async (t) => {
  const lab = await setup(t)
  const grant = await lab.open()
  const bad = [
    '/admin',
    '/apiary',
    '//other/path',
    '/api/a%2Fb',
    '/api/..%2fadmin',
    '/api/%252e%252e',
    '/api//notes',
    '/api/%00',
    '/api/../admin',
  ]
  for (const path of bad) await assert.rejects(grant.fetch(local(path)))
  await assert.rejects(grant.fetch(local('/api', { method: 'PUT' })))
  for (const changed of [
    { 'x-potty-reviewer': 'charles' },
    { 'x-potty-review': key() },
  ]) {
    const response = await lab.post('/review-gateway/call', {
      ...lab.headers,
      ...changed,
      'x-potty-grant': lab.handle(),
      'x-potty-method': 'GET',
      'x-potty-path': '/api',
    })
    assert.equal(response.status, 403)
  }
  await grant.close()
  assert.equal(lab.peer.targetCalls.length, 0)
  const approved = await lab.open(true)
  const response = await approved.fetch(
    local('/api/notes?id=1', {
      method: 'POST',
      headers: {
        cookie: 'secret=1',
        authorization: 'ambient',
        'x-user': 'private',
      },
      body: 'data',
    }),
  )
  assert.equal(await response.text(), 'test')
  assert.equal(response.headers.get('set-cookie'), null)
  assert.deepEqual(lab.peer.targetCalls, [target.address + ':8000'])
  assert.match(lab.peer.written(), /^POST \/api\/notes\?id=1 HTTP/)
  assert.doesNotMatch(
    lab.peer.written(),
    /cookie|authorization|x-user|x-potty/i,
  )
  for (const path of bad) {
    const reply = await lab.post('/review-gateway/call', {
      ...lab.headers,
      'x-potty-grant': lab.handle(),
      'x-potty-method': 'GET',
      'x-potty-path': path,
    })
    assert.equal(reply.status, 400)
  }
  await approved.close()
  await assert.rejects(approved.fetch(local('/api')))
  assert.equal(lab.peer.targetCalls.length, 1)
})

test('Operator revocation aborts ongoing HTTPS calls and prevents replay', async (t) => {
  const began = Promise.withResolvers<AbortSignal>()
  let calls = 0
  const lab = await setup(t, async (input) => {
    calls++
    began.resolve(input.signal)
    return new Promise((_, reject) =>
      input.signal.addEventListener('abort', () => reject(input.signal.reason)),
    )
  })
  const grant = await lab.open()
  const pending = grant.fetch(local('/api/notes'))
  const signal = await began.promise
  const queued = grant.fetch(local('/api/notes'))
  await delay(50)
  lab.gateway.revoke(review, 'alice')
  assert.equal(signal.aborted, true)
  await Promise.all([assert.rejects(pending), assert.rejects(queued)])
  await assert.rejects(grant.fetch(local('/api')))
  assert.equal(calls, 1)
  assert.equal(lab.gateway.stats().grants, 0)
  assert.deepEqual(await listGatewayServices(review, lab.options), [])
  await grant.close()
})

test('Calls beyond the active limit wait in turn, and a full queue is refused', async (t) => {
  const gate = Promise.withResolvers<void>()
  let active = 0
  let peak = 0
  const lab = await setup(t, async () => {
    peak = Math.max(peak, ++active)
    await gate.promise
    active--
    return new Response('ok')
  })
  const grant = await lab.open()
  let refused = 0
  const full = Promise.withResolvers<void>()
  // One active call and sixteen waiting. Any other is turned away at once.
  const calls = Array.from({ length: 19 }, () =>
    grant.fetch(local('/api/notes')).then(
      (response) => response.text(),
      () => {
        if (++refused === 2) full.resolve()
        return 'refused'
      },
    ),
  )
  await full.promise
  assert.equal(active, 1)
  gate.resolve()
  const results = await Promise.all(calls)
  assert.equal(results.filter((result) => result === 'ok').length, 17)
  assert.equal(peak, 1)
  assert.equal(lab.gateway.stats().active, 0)
  await grant.close()
})

test('Deny oversized bodies, redirects and stale reviews with no retries', async (t) => {
  let calls = 0
  const lab = await setup(t, async (input) => {
    calls++
    assert.equal(input.headers.get('authorization'), null)
    return calls === 1
      ? Response.redirect('https://other.invalid')
      : new Response('x'.repeat(257))
  })
  const grant = await lab.open(true)
  await assert.rejects(
    grant.fetch(local('/api', { method: 'POST', body: 'x'.repeat(129) })),
  )
  assert.equal(calls, 0)
  await assert.rejects(grant.fetch(local('/api')))
  await assert.rejects(grant.fetch(local('/api')))
  assert.equal(calls, 2)
  lab.expire()
  await assert.rejects(grant.fetch(local('/api')))
  await grant.close()
  assert.equal(calls, 2)
})

test('An offer cannot migrate to a new review, mutate in place or open twice. Abort ends access and NetBird loss closes it', async (t) => {
  const lab = await setup(t)
  const [offer] = await listGatewayServices(review, lab.options)
  assert.ok(offer)
  await assert.rejects(openGatewayService(key(), offer, lab.options))
  await assert.rejects(
    openGatewayService(review, { ...offer, allowWrites: true }, lab.options),
  )
  assert.ok(Object.isFrozen(offer))
  const owner = new AbortController()
  const grant = await openGatewayService(review, offer, {
    ...lab.options,
    signal: owner.signal,
  })
  await assert.rejects(openGatewayService(review, offer, lab.options))
  owner.abort()
  assert.equal(grant.signal.aborted, true)
  await grant.close()
  assert.equal(lab.gateway.stats().grants, 0)
  await assert.rejects(openGatewayService(review, offer, lab.options))
  const second = await lab.open()
  lab.peer.lose()
  await Promise.resolve()
  assert.equal(lab.gateway.stats().grants, 0)
  await assert.rejects(second.fetch(local('/api')))
  await second.close()
})

test('A trusted NetBird provisioning plan requests one exact isolated peer, validates effective routes and includes teardown', async () => {
  const { provisionPlan, checkPlan } =
    await import('../services/review-gateway/provision.ts')
  const expiry = Date.now() + 60_000
  const plan = provisionPlan(policy(), 'notes', expiry)
  assert.equal(plan.enrollment.oneUse, true)
  assert.equal(plan.enrollment.ephemeral, true)
  assert.ok(!JSON.stringify(plan).includes('alice'))
  assert.deepEqual(plan.cleanup, [
    'revoke-grants',
    'remove-rule',
    'remove-peer',
    'remove-group',
  ])
  const fake = {
    enrollmentKeyActive: false,
    expiresAt: expiry,
    peerGroup: plan.peerGroup,
    destinations: [plan.rule],
  }
  assert.equal(checkPlan(plan, fake), true)
  for (const extra of [
    { enrollmentKeyActive: true },
    { expiresAt: expiry + 1 },
    { peerGroup: 'All' },
    { destinations: [plan.rule, { ...plan.rule, address: '*', port: 80 }] },
    { destinations: [{ ...plan.rule, bidirectional: true }] },
  ])
    assert.throws(() => checkPlan(plan, { ...fake, ...extra }))
  assert.throws(() => provisionPlan(policy(), 'unknown', expiry))
  assert.throws(() => provisionPlan(policy(), 'notes', Date.now() - 1))
})

test('Service deadlines release work and call limits and read-only policies still apply after timeouts', async (t) => {
  let calls = 0
  let interrupted = false
  const lab = await setup(
    t,
    async (request) => {
      calls++
      return new Promise((_, reject) =>
        request.signal.addEventListener('abort', () => {
          interrupted = true
          reject(request.signal.reason)
        }),
      )
    },
    true,
  )
  await assert.rejects(lab.open(true))
  const link = await lab.open()
  t.after(() => link.close().catch(() => {}))
  await assert.rejects(link.fetch(local('/api')))
  assert.equal(interrupted, true)
  await assert.rejects(link.fetch(local('/api')))
  assert.equal(calls, 1)
  await link.close()
})

test('HTTPS uses only its selected IPv4 socket with strict name verification, without DNS or implicit proxy headers', () => {
  const approved = {
    kind: 'https',
    hostname: 'api.example.org',
    port: 443,
    address: '93.184.216.34',
  } as const
  assert.deepEqual(publicSocket(approved), {
    hostname: approved.address,
    port: 443,
    servername: approved.hostname,
    rejectUnauthorized: true,
  })
  assert.throws(() => publicSocket({ ...approved, address: '127.0.0.1' }))
  assert.throws(() =>
    publicSocket({ ...approved, address: 'private.internal' }),
  )
})
test('An observed grant reports administrative revocation without another service request', async (t) => {
  const lab = await setup(t)
  const [offer] = await listGatewayServices(review, lab.options)
  const grant = await openGatewayService(review, offer!, {
    ...lab.options,
    monitor: true,
  })
  const ended = once(grant.signal, 'abort', {
    signal: AbortSignal.timeout(2000),
  })
  assert.equal(await (await grant.fetch(local('/api'))).text(), 'test')
  lab.gateway.revoke(review)
  await ended
  assert.deepEqual(lab.gateway.stats(), { calls: 1, active: 0, grants: 0 })
  await grant.close()
})
test('An observed grant requires a single active stream and closes on transport loss', async (t) => {
  const lab = await setup(t)
  const choices = await lab.post('/review-gateway/list', lab.headers)
  const [{ revision }] = await choices.json()
  const opened = await lab.post('/review-gateway/open', {
    ...lab.headers,
    'x-potty-offer': revision,
    'x-potty-writes': 'no',
    'x-potty-monitor': 'yes',
  })
  const headers = {
    ...lab.headers,
    'x-potty-grant': opened.headers.get('x-potty-grant')!,
  }
  const attempted = () =>
    lab.post('/review-gateway/call', {
      ...headers,
      'x-potty-method': 'GET',
      'x-potty-path': '/api',
    })
  assert.equal(opened.status, 200)
  const reader = opened.body!.getReader()
  assert.deepEqual((await reader.read()).value, Uint8Array.of(1))
  assert.equal((await attempted()).status, 200)
  await reader.cancel()
  for (let i = 0; i < 80 && lab.gateway.stats().grants; i++) await delay(10)
  assert.equal(lab.gateway.stats().grants, 0)
  assert.equal((await attempted()).status, 403)
})
test('A buffering or incompatible proxy cannot silently drop required monitoring', async (t) => {
  const lab = await setup(t)
  const [offer] = await listGatewayServices(review, lab.options)
  await assert.rejects(
    openGatewayService(review, offer!, {
      monitor: true,
      send: async (url, init) => {
        const response = await lab.options.send(url, init)
        if (url.endsWith('/open')) {
          await response.body?.cancel()
          return new Response('invalid', { headers: response.headers })
        }
        return response
      },
    }),
  )
  for (let i = 0; i < 80 && lab.gateway.stats().grants; i++) await delay(10)
  assert.equal(lab.gateway.stats().grants, 0)
})
test('The gateway releases capacity when an adapter ignores abort and cancels late bodies', async (t) => {
  const late = Promise.withResolvers<Response>()
  const lab = await setup(t, () => late.promise, true)
  const link = await lab.open()
  t.after(() => link.close().catch(() => {}))
  await assert.rejects(link.fetch(local('/api')))
  assert.equal(lab.gateway.stats().active, 0)
  const cancelled = Promise.withResolvers<void>()
  late.resolve(
    new Response(
      new ReadableStream({
        cancel() {
          cancelled.resolve()
        },
      }),
    ),
  )
  await cancelled.promise
  await link.close()
})
test('A stalled response stream is cancelled when the gateway reaches its deadline', async (t) => {
  let released = false
  const lab = await setup(
    t,
    async () =>
      new Response(
        new ReadableStream({
          cancel() {
            released = true
          },
        }),
      ),
    true,
  )
  const link = await lab.open()
  t.after(() => link.close().catch(() => {}))
  await assert.rejects(link.fetch(local('/api')))
  assert.equal(lab.gateway.stats().active, 0)
  assert.ok(released)
  await link.close()
})
test('Public HTTPS requires both a separate explicit confirmation and a live monitor, even for an authenticated reviewer', async (t) => {
  const calls: string[] = []
  const lab = await setup(
    t,
    async (input) => {
      calls.push(input.url)
      return new Response('synthetic read')
    },
    false,
    true,
  )
  const [offer] = await listGatewayServices(review, lab.options)
  assert.equal(offer!.kind, 'internet')
  await assert.rejects(
    openGatewayService(review, offer!, { ...lab.options, monitor: true }),
  )
  await assert.rejects(
    openGatewayService(review, offer!, { ...lab.options, allowInternet: true }),
  )
  await assert.rejects(
    openGatewayService(review, offer!, {
      ...lab.options,
      allowInternet: true,
      monitor: true,
      allowWrites: true,
    }),
  )
  const [raw] = await (
    await lab.post('/review-gateway/list', lab.headers)
  ).json()
  for (const extra of [
    { 'x-potty-monitor': 'yes' },
    { 'x-potty-internet': 'public-https' },
    { 'x-potty-monitor': 'yes', 'x-potty-internet': 'wrong' },
  ] as Record<string, string>[]) {
    const attempted = await lab.post('/review-gateway/open', {
      ...lab.headers,
      'x-potty-writes': 'no',
      'x-potty-offer': raw.revision,
      ...extra,
    })
    assert.equal(attempted.status, 403)
  }
  assert.equal(lab.gateway.stats().grants, 0)
  const grant = await openGatewayService(review, offer!, {
    ...lab.options,
    monitor: true,
    allowInternet: true,
  })
  const url = '/https/asset.synthetic-samples.org/palette?t=1'
  await assert.rejects(grant.fetch(local('/api/notes')))
  await assert.rejects(grant.fetch(local('/https/localhost')))
  await assert.rejects(
    grant.fetch(local(url, { method: 'POST', body: 'forbidden' })),
  )
  assert.deepEqual(calls, [])
  assert.equal(await (await grant.fetch(local(url))).text(), 'synthetic read')
  assert.deepEqual(calls, ['http://localhost/palette?t=1'])
  lab.gateway.revoke(review, 'alice')
  if (!grant.signal.aborted)
    await once(grant.signal, 'abort', { signal: AbortSignal.timeout(3000) })
  await assert.rejects(grant.fetch(local(url)))
  assert.deepEqual(calls, ['http://localhost/palette?t=1'])
  await grant.close()
})
