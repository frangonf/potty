import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import * as fc from 'fast-check'
import { generation } from './generation.ts'
import * as emitted from '../dist/runtime/packages/session/composition.mjs'
import * as routes from '../dist/runtime/packages/session/review-route.mjs'
import type { LinkMethod } from '../packages/session/src/composition.ts'
import type {
  Environment,
  ServiceGrant,
} from '../packages/session/src/environment.ts'

const { createComposition, parseComposition } =
  emitted as unknown as typeof import('../packages/session/src/composition.ts')
const grantService =
  routes.grantService as typeof import('../packages/session/src/review-route.ts').grantService
const source = { review: 'app', service: 'api' }
const destination = { review: 'storage', service: 'data' }
const plan = {
  version: 1,
  reviews: {
    app: { sha256: 'a'.repeat(64) },
    storage: { sha256: 'b'.repeat(64) },
  },
  links: { records: { from: source, to: destination } },
}
const methods: LinkMethod[] = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']
const event = fc.constantFrom(
  'replace source',
  'replace target',
  'revoke',
  'abort consent',
  'advance time',
  'regrant',
  'read',
  'write',
)
const selection = fc.subarray(methods, { minLength: 1 })
const lifetime = 60000

const outstanding = new Set<() => void>()
after(() => {
  const count = outstanding.size
  for (const close of outstanding) close()
  assert.equal(count, 0, 'every generated service grant must be released')
})

// Both reviews are borrowed. Simulate only the environment hooks that
// Composition consumes. The service reservation and stream gate are real.
function pair() {
  const events: string[] = []
  let route: ReturnType<typeof grantService> | undefined
  let owner = new AbortController(),
    server = new AbortController()
  const app = {
    state: 'ready',
    sha256: plan.reviews.app.sha256,
    services: () => ['api'],
    get signal() {
      return owner.signal
    },
    connect(name, serve, settings) {
      assert.equal(name, 'api')
      if (route) throw Error('Occupied')
      route = grantService(serve, settings, () => {
        outstanding.delete(route!.access.close)
        route = undefined
      })
      outstanding.add(route.access.close)
      return route.access
    },
  } satisfies Partial<Environment>
  const storage = {
    state: 'ready',
    sha256: plan.reviews.storage.sha256,
    services: () => ['data'],
    get signal() {
      return server.signal
    },
    async fetchGuest(request, name) {
      assert.equal(name, 'data')
      assert.equal(request.url, 'http://localhost/items?q=42')
      assert.equal(request.credentials, 'omit')
      assert.equal(request.redirect, 'error')
      assert.equal(request.referrer, '')
      assert.equal(request.referrerPolicy, 'no-referrer')
      assert.deepEqual([...request.headers], [['content-type', 'text/plain']])
      events.push(request.method)
      return new Response(null, {
        status: 201,
        headers: { 'X-Private': 'no', 'Content-Type': 'text/plain' },
      })
    },
  } satisfies Partial<Environment>
  return {
    reviews: { app: app as Environment, storage: storage as Environment },
    events,
    get signal() {
      return route?.access.signal
    },
    async request(method: LinkMethod) {
      if (!route) return 200
      const result = await route.fetch(
        new Request('http://localhost/items?q=42', {
          method,
          headers: {
            'Content-Type': 'text/plain',
            'X-Internal': 'no',
            Authorization: 'invalid',
            Cookie: 'k=v',
          },
        }),
      )
      if (result.status === 201)
        assert.deepEqual([...result.headers], [['content-type', 'text/plain']])
      await result.body?.cancel()
      return result.status
    },
    resetSource() {
      owner.abort()
      owner = new AbortController()
    },
    resetTarget() {
      server.abort()
      server = new AbortController()
    },
  }
}

test('permission traces never inherit an approval across review generations, expiry or cancellation', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  await fc.assert(
    fc.property(
      selection,
      fc.array(fc.tuple(event, selection), { minLength: 2, maxLength: 12 }),
      fc.boolean(),
      async (initial, steps, abortOwner) => {
        const host = pair()
        const owner = new AbortController()
        const group = createComposition(plan, {
          reviews: host.reviews,
          signal: owner.signal,
        })
        const grants: ServiceGrant[] = []
        let current: ServiceGrant | undefined
        let consent: AbortController | undefined
        let allowed: LinkMethod[] = []
        async function approve(requested: LinkMethod[]) {
          const expiresAt = Date.now() + lifetime
          const options = {
            methods: [...requested],
            expiresAt,
          }
          if (current) {
            await assert.rejects(group.connect('records', options), /Occupied/)
            return
          }
          consent = new AbortController()
          const access = await group.connect('records', {
            ...options,
            signal: consent.signal,
          })
          options.methods.length = 0
          assert.deepEqual(access.methods, requested)
          assert.equal(
            access.allowWrites,
            requested.some((m) => m !== 'GET' && m !== 'HEAD'),
          )
          assert.equal(access.expiresAt, expiresAt)
          current = access
          grants.push(access)
          allowed = requested
        }
        const expected: string[] = []
        async function check(method: LinkMethod) {
          const pass = current && allowed.includes(method)
          if (pass) expected.push(method)
          assert.equal(
            await host.request(method),
            !current ? 200 : pass ? 201 : 403,
          )
          assert.deepEqual(host.events, expected)
          assert.equal(host.signal, current?.signal)
          for (const grant of grants)
            assert.equal(grant.signal.aborted, grant !== current)
        }
        try {
          await group.start()
          await check('GET')
          await approve(initial)
          for (const [operation, requested] of steps) {
            if (operation === 'regrant') await approve(requested)
            else if (operation === 'read') await check('GET')
            else if (operation === 'write') await check('POST')
            else {
              if (operation === 'replace source') host.resetSource()
              if (operation === 'replace target') host.resetTarget()
              if (operation === 'revoke') current?.close()
              if (operation === 'abort consent') consent?.abort()
              if (operation === 'advance time') {
                t.mock.timers.tick(lifetime - 1)
                await check(requested[0]!)
                t.mock.timers.tick(1)
              }
              current = undefined
            }
            await check(requested[0]!)
          }
          if (!current) await approve(initial)
          if (abortOwner) owner.abort()
          else await group.dispose()
          current = undefined
          await check('POST')
          assert.equal(group.state, 'disposed')
          await assert.rejects(
            group.connect('records', {
              methods: ['GET'],
              expiresAt: Date.now() + lifetime,
            }),
          )
        } finally {
          await group.dispose()
          for (const grant of grants) grant.close()
        }
      },
    ),
    generation(0x41555448, 24),
  )
})

test('inert plans reject any permission in the document and all cyclic dependencies', () => {
  const names = fc.uniqueArray(fc.integer({ min: 0, max: 100 }), {
    minLength: 2,
    maxLength: 8,
  })
  fc.assert(
    fc.property(
      names,
      fc.constantFrom(
        'allowWrites',
        'methods',
        'signal',
        'expiresAt',
        'network',
        'token',
        'host',
      ),
      (ids, key) => {
        const reviews = Object.fromEntries(
          ids.map((id, i) => [
            'r' + id,
            {
              sha256: 'b'.repeat(64),
              dependsOn: i ? ['r' + ids[i - 1]] : [],
            },
          ]),
        )
        const from = { review: 'r' + ids.at(-1), service: 'api' }
        const to = { review: 'r' + ids[0], service: 'data' }
        const valid = {
          version: 1,
          reviews,
          links: { chain: { from, to, health: '/health' } },
        }
        assert.deepEqual(parseComposition(valid), valid)
        for (const input of [
          { ...valid, [key]: true },
          { ...valid, links: { chain: { from, to, [key]: true } } },
          {
            ...valid,
            links: { chain: { from: { ...from, [key]: true }, to } },
          },
          { ...valid, links: { chain: { from: to, to: from } } },
        ])
          assert.throws(() => parseComposition(input))
      },
    ),
    generation(0x41434c31, 24),
  )
})

test('an external service receives no probes or app data outside the approved method set and slot lifetime', async () => {
  const { reviews, request } = pair()
  const slot = new AbortController()
  let calls = 0
  const expiresAt = Date.now() + lifetime
  const external = {
    fetch: async (req: Request) => {
      calls++
      assert.equal(req.method, 'GET')
      if (calls === 1) {
        assert.equal(req.url, 'http://localhost/health')
        return new Response(null, { status: 204 })
      }
      return new Response(null, { status: 202 })
    },
    signal: slot.signal,
    expiresAt,
  }
  const group = createComposition(
    {
      ...plan,
      external: ['local'],
      links: {
        records: { from: source, to: { external: 'local' }, health: '/health' },
      },
    },
    { reviews, external: { local: external } },
  )
  try {
    await group.start()
    for (const forbidden of [
      [],
      ['POST'],
      ['GET', 'OPTIONS'],
      ['GET', 'GET'],
      ['GET', 'TRACE'],
    ]) {
      await assert.rejects(
        group.connect('records', {
          methods: forbidden as LinkMethod[],
          expiresAt,
        }),
      )
    }
    for (const deadline of [
      expiresAt + 1,
      Date.now() - 1,
      expiresAt - 0.1,
      NaN,
      Infinity,
    ]) {
      await assert.rejects(
        group.connect('records', { methods: ['GET'], expiresAt: deadline }),
      )
    }
    assert.equal(calls, 0)
    const access = await group.connect('records', {
      methods: ['GET'],
      expiresAt,
    })
    assert.equal(calls, 1)
    assert.equal(await request('GET'), 202)
    assert.equal(await request('POST'), 403)
    slot.abort()
    assert.ok(access.signal.aborted)
    assert.equal(await request('GET'), 200)
    await assert.rejects(
      group.connect('records', { methods: ['GET'], expiresAt }),
    )
    assert.equal(calls, 2)
  } finally {
    await group.dispose()
  }
})

test('invalid authorizations are refused before reserving a route or contacting either endpoint', async (t) => {
  const now = 1000
  t.mock.timers.enable({ apis: ['Date'], now })
  const host = pair()
  const group = createComposition(plan, { reviews: host.reviews })
  const approval = { methods, expiresAt: now + 3600000 }
  t.after(() => group.dispose())
  await assert.rejects(group.connect('records', approval), /route unavailable/)
  await group.start()
  await assert.rejects(
    group.connect('constructor', approval),
    /route unavailable/,
  )
  for (const endpoint of Object.values(host.reviews)) {
    Object.assign(endpoint, { state: 'resetting' })
    await assert.rejects(
      group.connect('records', approval),
      /Review unavailable/,
    )
    Object.assign(endpoint, { state: 'ready' })
  }
  for (const change of [
    { methods: [] },
    { methods: ['POST', 'POST'] },
    { methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'TRACE'] },
    { methods: [1] },
    { methods: 'GET' },
    { methods: new Set(methods) },
    { expiresAt: now },
    { expiresAt: now - 1 },
    { expiresAt: now + 1.5 },
    { expiresAt: approval.expiresAt + 1 },
  ]) {
    const bad = { ...approval, ...change } as typeof approval
    await assert.rejects(group.connect('records', bad), /explicit methods/)
  }
  await assert.rejects(
    group.connect('records', { ...approval, signal: AbortSignal.abort() }),
  )
  assert.equal(host.signal, undefined)
  assert.deepEqual(host.events, [])
  const grant = await group.connect('records', approval)
  assert.deepEqual(grant.methods, methods)
  for (const method of methods) assert.equal(await host.request(method), 201)
  grant.close()
})

test('no forwarding during a probe and no late activation at the expiry deadline', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const { reviews, request } = pair()
  const probe = Promise.withResolvers<Response>()
  const started = Promise.withResolvers<void>()
  const controller = new AbortController()
  let calls = 0
  const local = {
    signal: controller.signal,
    expiresAt: 10000,
    async fetch() {
      ++calls
      if (calls === 1) return new Response('unhealthy', { status: 503 })
      started.resolve()
      return probe.promise
    },
  }
  const group = createComposition(
    {
      ...plan,
      external: ['local'],
      links: {
        records: { from: source, to: { external: 'local' }, health: '/health' },
      },
    },
    { reviews, external: { local } },
  )
  t.after(() => group.dispose())
  await group.start()
  const approval = { methods, expiresAt: local.expiresAt }
  await assert.rejects(
    group.connect('records', approval),
    /Health check failed/,
  )
  assert.equal(await request('GET'), 200)
  const pending = group.connect('records', approval)
  await Promise.resolve()
  assert.equal(calls, 2)
  await started.promise
  assert.equal(await request('POST'), 503)
  assert.equal(calls, 2)
  t.mock.timers.setTime(local.expiresAt)
  probe.resolve(new Response('ready'))
  await assert.rejects(pending, /Expired composition grant/)
  assert.equal(await request('GET'), 200)
})

test('expiry between dispatch and forwarding cannot deliver a write', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const host = pair()
  const group = createComposition(plan, { reviews: host.reviews })
  t.after(() => group.dispose())
  await group.start()
  const grant = await group.connect('records', {
    methods: ['POST'],
    expiresAt: 5000,
  })
  t.after(() => grant.close())
  const pending = host.request('POST')
  t.mock.timers.setTime(grant.expiresAt)
  await assert.rejects(pending, /Expired composition grant/)
  assert.deepEqual(host.events, [])
})

test('revoking a blocked external probe aborts the request without waiting for its provider', async (t) => {
  const host = pair()
  const probe = Promise.withResolvers<Response>()
  const started = Promise.withResolvers<AbortSignal>()
  const controller = new AbortController()
  const local = {
    signal: controller.signal,
    expiresAt: Date.now() + lifetime,
    async fetch(request: Request) {
      started.resolve(request.signal)
      return probe.promise
    },
  }
  const group = createComposition(
    {
      ...plan,
      external: ['local'],
      links: {
        records: { from: source, to: { external: 'local' }, health: '/health' },
      },
    },
    { reviews: host.reviews, external: { local } },
  )
  t.after(() => group.dispose())
  t.after(() => probe.resolve(new Response('late')))
  await group.start()
  const pending = group.connect('records', {
    methods: ['GET'],
    expiresAt: local.expiresAt,
  })
  const signal = await Promise.race([started.promise, pending.then(() => null)])
  assert.ok(signal)
  const refused = pending.then(
    () => false,
    () => true,
  )
  controller.abort()
  // The pending handler must settle by the next event-loop turn, even
  // though the provider deliberately ignores the request signal.
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.ok(signal.aborted)
  assert.equal(await Promise.race([refused, false]), true)
  assert.equal(host.signal, undefined)
})
