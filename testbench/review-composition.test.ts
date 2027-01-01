import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import * as composition from '../dist/runtime/packages/session/composition.mjs'
const { createComposition, parseComposition } =
  composition as unknown as typeof import('../packages/session/src/composition.ts')
import type {
  Environment,
  EnvironmentState,
  ServiceFetcher,
} from '../packages/session/src/environment.ts'
import * as routing from '../dist/runtime/packages/session/review-route.mjs'
const { grantService } =
  routing as typeof import('../packages/session/src/review-route.ts')

const endpoint = (review: string) => ({ review, service: 'api' })
const a = 'a'.repeat(64),
  b = 'b'.repeat(64)
const route = { from: endpoint('front'), to: endpoint('back') }
const plan = {
  version: 1,
  reviews: { front: { sha256: a }, back: { sha256: b } },
  links: { data: route },
}
const expires = () => Date.now() + 60000
const read = () => ({ methods: ['GET'] as const, expiresAt: expires() })
const request = (method = 'GET') =>
  new Request('http://localhost/api/notes?q=1', {
    method,
    headers: {
      Authorization: 'Bearer test',
      'X-Internal-Key': 'no',
      Cookie: 'a=b',
      'Content-Type': 'text/plain',
    },
  })

// A failed assertion must not leave the grant's wall-clock timer active.
const outstanding = new Set<() => void>()
after(() => {
  const count = outstanding.size
  for (const close of outstanding) close()
  assert.equal(count, 0, 'every service grant must be released')
})

function fixture(
  options: {
    borrow?: boolean
    onStart?: (name: string) => Promise<void>
    backend?: ServiceFetcher
  } = {},
) {
  const events: string[] = []
  function review(name: string, sha256: string) {
    let state: EnvironmentState =
      options.borrow && name === 'front' ? 'ready' : 'idle'
    let generation = new AbortController()
    let grant: ReturnType<typeof grantService> | undefined
    const node = {
      get state() {
        return state
      },
      get signal() {
        return generation.signal
      },
      sha256,
      services: () => ['api', 'other'],
      async start() {
        events.push('start ' + name)
        state = 'starting'
        await options.onStart?.(name)
        generation.signal.throwIfAborted()
        state = 'ready'
      },
      async dispose() {
        events.push('dispose ' + name)
        state = 'disposed'
        generation.abort()
      },
      async reset() {
        generation.abort()
        generation = new AbortController()
      },
      async fetch(req: Request) {
        if (grant) return grant.fetch(req)
        return new Response('default ' + name)
      },
      async fetchGuest(req: Request, service: string) {
        events.push(
          name +
            ' ' +
            service +
            ' ' +
            req.method +
            ' ' +
            new URL(req.url).pathname,
        )
        return options.backend?.(req) ?? new Response(name)
      },
      connect(
        service: string,
        serve: ServiceFetcher,
        settings: Parameters<Environment['connect']>[2],
      ) {
        assert.equal(service, 'api')
        if (grant) throw Error('Already connected')
        grant = grantService(serve, settings, () => {
          outstanding.delete(grant!.access.close)
          grant = undefined
        })
        outstanding.add(grant.access.close)
        return grant.access
      },
    }
    return node as unknown as Environment
  }
  const front = review('front', a),
    back = review('back', b)
  return { events, front, back, reviews: { front, back } }
}

test('invalid plans and mismatched services launch nothing', () => {
  const { events, reviews } = fixture()
  for (const bad of [
    { ...plan, version: 2 },
    { ...plan, network: 'allow' },
    { ...plan, links: { bad: { ...route, token: 'no' } } },
    { ...plan, links: { bad: { ...route, to: { external: 'unknown' } } } },
    { ...plan, links: { bad: { ...route, health: 'https://invalid.local' } } },
    { ...plan, links: { bad: { ...route, health: '//localhost' } } },
    { ...plan, links: { bad: { ...route, health: '/../private' } } },
    { ...plan, links: { a: route, b: route } },
    {
      ...plan,
      links: { a: route, b: { from: endpoint('back'), to: endpoint('front') } },
    },
    {
      ...plan,
      reviews: { ...plan.reviews, back: { sha256: b, dependsOn: ['front'] } },
    },
    {
      ...plan,
      reviews: {
        ...plan.reviews,
        front: { sha256: a, dependsOn: ['missing'] },
      },
    },
    { ...plan, external: ['constructor'] },
    { ...plan, external: ['front'] },
    { ...plan, reviews: { ...plan.reviews, back: { sha256: a } } },
    {
      ...plan,
      links: { a: { ...route, to: { review: 'back', service: 'undeclared' } } },
    },
  ])
    assert.throws(() => createComposition(bad, { reviews }))
  assert.throws(() =>
    createComposition(plan, {
      reviews: { front: reviews.front, back: reviews.front },
    }),
  )
  assert.deepEqual(events, [])
})

test('dependencies start first, the JSON stays inert, no permission is inherited, shutdown reverses order', async () => {
  const { events, reviews, front } = fixture()
  const reviewed = parseComposition(plan)
  const group = createComposition(reviewed, { reviews })
  reviewed.links.data!.from.service = 'other'
  assert.deepEqual(events, [])
  await Promise.all([group.start(), group.start()])
  assert.deepEqual(events, ['start back', 'start front'])
  assert.equal(await (await front.fetch(request())).text(), 'default front')
  const access = await group.connect('data', read())
  assert.equal(access.requestCount, 0)
  assert.equal((await front.fetch(request('HEAD'))).status, 403)
  assert.equal((await front.fetch(request('DELETE'))).status, 403)
  assert.equal(await (await front.fetch(request())).text(), 'back')
  assert.equal(access.requestCount, 1)
  assert.deepEqual(events.slice(2), ['back api GET /api/notes'])
  await assert.rejects(group.connect('data', read()))
  await Promise.all([group.dispose(), group.dispose()])
  assert.ok(access.signal.aborted)
  assert.deepEqual(events.slice(-2), ['dispose front', 'dispose back'])
  await assert.rejects(group.start(), /Composition unavailable/)
  await assert.rejects(group.connect('data', read()))
})

test('a borrowed ready environment survives rollback and a late startup failure closes every owned guest', async () => {
  const borrowed = fixture({ borrow: true })
  const group = createComposition(plan, { reviews: borrowed.reviews })
  await group.start()
  await group.dispose()
  assert.deepEqual(borrowed.events, ['start back', 'dispose back'])
  assert.equal(borrowed.front.state, 'ready')
  const failure = fixture({
    onStart: async (name) => {
      if (name === 'front') throw Error('startup failed')
    },
  })
  const other = createComposition(plan, { reviews: failure.reviews })
  await assert.rejects(other.start(), /startup failed/)
  assert.equal(other.state, 'failed')
  assert.deepEqual(failure.events, [
    'start back',
    'start front',
    'dispose front',
    'dispose back',
  ])
  await other.dispose()
  assert.equal(failure.events.length, 4)
})

test('disposal during startup never launches the next node', async () => {
  const starting = Promise.withResolvers<void>(),
    ready = Promise.withResolvers<void>()
  const { reviews, events } = fixture({
    onStart: async () => {
      starting.resolve()
      await ready.promise
    },
  })
  const group = createComposition(plan, { reviews })
  const pending = group.start()
  await Promise.resolve()
  assert.deepEqual(events, ['start back'])
  await starting.promise
  const refused = assert.rejects(pending)
  await group.dispose()
  ready.resolve()
  await refused
  assert.equal(group.state, 'disposed')
  assert.deepEqual(events, ['start back', 'dispose back'])
})

test('explicit method and expiry grants survive neither endpoint reset, and never leak ambient headers', async (t) => {
  const captured: Request[] = []
  const { reviews, front, back } = fixture({
    backend: async (req) => {
      captured.push(req)
      return new Response('ok', {
        headers: {
          'Set-Cookie': 'blocked',
          'Content-Type': 'text/plain',
          'X-Hidden': 'blocked',
        },
      })
    },
  })
  const group = createComposition(plan, { reviews })
  t.after(() => group.dispose())
  await group.start()
  for (const endpoint of [front, back]) {
    const access = await group.connect('data', {
      methods: ['POST'],
      expiresAt: expires(),
    })
    assert.equal((await front.fetch(request())).status, 403)
    assert.equal((await front.fetch(request('PUT'))).status, 403)
    const result = await front.fetch(request('POST'))
    assert.equal(await result.text(), 'ok')
    assert.deepEqual([...result.headers], [['content-type', 'text/plain']])
    assert.deepEqual(
      [...captured.at(-1)!.headers],
      [['content-type', 'text/plain']],
    )
    assert.equal(captured.at(-1)!.credentials, 'omit')
    assert.equal(captured.at(-1)!.referrerPolicy, 'no-referrer')
    await endpoint.reset()
    assert.ok(access.signal.aborted)
    assert.equal(await (await front.fetch(request())).text(), 'default front')
  }
  assert.equal(captured.length, 2)
})

test(
  'health probes need GET consent, reserve the route, and fail closed on reset',
  { timeout: 1000 },
  async (t) => {
    const blocked = Promise.withResolvers<Response>(),
      observed = Promise.withResolvers<void>()
    const { reviews, front, back, events } = fixture({
      backend: async () => {
        observed.resolve()
        return blocked.promise
      },
    })
    const group = createComposition(
      { ...plan, links: { data: { ...route, health: '/ready' } } },
      { reviews },
    )
    t.after(() => group.dispose())
    await group.start()
    await assert.rejects(
      group.connect('data', { methods: ['POST'], expiresAt: expires() }),
    )
    assert.equal(events.length, 2)
    const connecting = group.connect('data', read())
    await observed.promise
    await assert.rejects(group.connect('data', read()))
    const checking = await front.fetch(request())
    assert.equal(checking.status, 503)
    assert.equal(await checking.text(), 'Checking service')
    await back.reset()
    await assert.rejects(connecting)
    let discarded = false
    blocked.resolve(
      new Response(
        new ReadableStream({
          cancel() {
            discarded = true
          },
        }),
      ),
    )
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.ok(discarded)
    assert.equal(await (await front.fetch(request())).text(), 'default front')
    assert.deepEqual(events.slice(2), ['back api GET /ready'])
  },
)

test('an external slot must be explicitly bound, scoped in time and revoked while streaming', async (t) => {
  const { front, reviews } = fixture()
  const externalPlan = {
    ...plan,
    external: ['local'],
    links: {
      data: { from: route.from, to: { external: 'local' }, health: '/ok' },
    },
  }
  assert.throws(() => createComposition(externalPlan, { reviews }))
  const controller = new AbortController()
  let cancelled = false,
    calls = 0
  const local = {
    signal: controller.signal,
    expiresAt: expires(),
    async fetch(req: Request) {
      calls++
      if (req.url.endsWith('/ok')) return new Response('ok')
      return new Response(
        new ReadableStream({
          start(out) {
            out.enqueue(Uint8Array.of(7))
          },
          cancel() {
            cancelled = true
          },
        }),
      )
    },
  }
  const group = createComposition(externalPlan, {
    reviews,
    external: { local },
  })
  t.after(() => group.dispose())
  await group.start()
  await assert.rejects(
    group.connect('data', { methods: ['GET'], expiresAt: local.expiresAt + 1 }),
  )
  await assert.rejects(
    group.connect('data', { methods: ['GET'], expiresAt: Date.now() - 1 }),
  )
  assert.equal(calls, 0)
  const grant = await group.connect('data', {
    ...read(),
    expiresAt: local.expiresAt,
  })
  const stream = (await front.fetch(request())).body!.getReader()
  assert.equal((await stream.read()).value?.[0], 7)
  const pending = stream.read()
  controller.abort()
  await assert.rejects(pending)
  assert.ok(grant.signal.aborted && cancelled)
  assert.equal(calls, 2)
  await assert.rejects(
    group.connect('data', { ...read(), expiresAt: local.expiresAt }),
  )
})

test('existing routes are never displaced or followed through another guest', async (t) => {
  const { front, back, reviews, events } = fixture()
  const group = createComposition(
    { ...plan, links: { data: { ...route, health: '/ready' } } },
    { reviews },
  )
  t.after(() => group.dispose())
  await group.start()
  const existing = front.connect('api', async () => new Response('existing'), {
    expiresAt: expires(),
  })
  const unrelated = back.connect('api', async () => new Response('unrelated'), {
    expiresAt: expires(),
  })
  t.after(() => unrelated.close())
  t.after(() => existing.close())
  await assert.rejects(group.connect('data', read()), /Already connected/)
  assert.equal(await (await front.fetch(request())).text(), 'existing')
  assert.equal(events.length, 2)
  existing.close()
  const controller = new AbortController()
  const grant = await group.connect('data', {
    ...read(),
    signal: controller.signal,
  })
  assert.equal(await (await front.fetch(request())).text(), 'back')
  assert.equal(await (await back.fetch(request())).text(), 'unrelated')
  assert.deepEqual(events.slice(2), [
    'back api GET /ready',
    'back api GET /api/notes',
  ])
  controller.abort()
  assert.ok(grant.signal.aborted)
  assert.equal(await (await front.fetch(request())).text(), 'default front')
})

test('failed or redirected readiness checks require another explicit grant, even after expiry', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  let response = () => new Response('busy', { status: 503 })
  const { front, reviews } = fixture({ backend: async () => response() })
  const group = createComposition(
    { ...plan, links: { data: { ...route, health: '/ready' } } },
    { reviews },
  )
  t.after(() => group.dispose())
  await group.start()
  await assert.rejects(group.connect('data', read()), /Health/)
  response = () => Response.redirect('https://blocked.invalid')
  await assert.rejects(group.connect('data', read()), /unavailable/)
  response = () => {
    t.mock.timers.setTime(65000)
    return new Response('ok')
  }
  await assert.rejects(group.connect('data', read()))
  assert.equal(await (await front.fetch(request())).text(), 'default front')
  response = () => new Response('ok')
  const grant = await group.connect('data', read())
  assert.equal(await (await front.fetch(request())).text(), 'ok')
  grant.close()
})
test('a provider cannot redirect the preview and ordinary client errors survive forwarding', async (t) => {
  let response = new Response(null)
  const { front, reviews } = fixture({ backend: async () => response })
  const group = createComposition(plan, { reviews })
  t.after(() => group.dispose())
  await group.start()
  const grant = await group.connect('data', read())
  t.after(() => grant.close())
  for (const status of [200, 299, 400, 404, 500]) {
    response = new Response(null, { status })
    assert.equal((await front.fetch(request())).status, status)
  }
  for (const invalid of [
    Response.error(),
    new Response(null, { status: 300 }),
    new Response(null, { status: 399 }),
    Object.defineProperty(new Response(null), 'redirected', { value: true }),
  ]) {
    response = invalid
    await assert.rejects(front.fetch(request()), /Service response unavailable/)
  }
  assert.equal(
    await (await front.fetch(request('HEAD'))).text(),
    'Method denied',
  )
})
