// Check the public composition limits independently of bindings. Invalid input
// must fail at inspection time, before a host offers the user a connection.
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { test } from 'node:test'
import * as emitted from '../dist/runtime/packages/session/composition.mjs'
import type { Environment } from '../packages/session/src/environment.ts'
import type { CompositionBindings } from '../packages/session/src/composition.ts'

const { createComposition, parseComposition } =
  emitted as unknown as typeof import('../packages/session/src/composition.ts')
const sha256 = 'f'.repeat(64)
const endpoint = (review: string, service = 'api') => ({ review, service })
const link = { from: endpoint('a'), to: endpoint('b') }
const plan = {
  version: 1,
  reviews: { a: { sha256 }, b: { sha256 } },
  links: { data: link },
}

test('inspection rejects invalid records, identifiers and digests before binding', () => {
  for (const value of [
    null,
    0,
    'hello',
    [],
    new Date(),
    Object.create(plan),
    { ...plan, token: null },
  ])
    assert.throws(() => parseComposition(value), /Invalid composition record/)
  assert.throws(() => parseComposition({ ...plan, version: '1' }), /version/)
  const allowed = 'a0-' + 'b'.repeat(29)
  const valid = { ...plan, external: [allowed] }
  assert.deepEqual(
    parseComposition(Object.assign(Object.create(null), valid)),
    valid,
  )
  for (const id of [
    null,
    ['foo'],
    1,
    'constructor',
    'A',
    '-',
    'a.',
    '.a',
    '',
    allowed + '0',
  ])
    assert.throws(
      () => parseComposition({ ...plan, external: [id] }),
      /composition name/,
    )
  for (const hash of [
    null,
    [sha256],
    'g'.repeat(64),
    sha256.slice(1),
    sha256 + '!',
    '!' + sha256,
  ])
    assert.throws(
      () =>
        parseComposition({
          ...plan,
          reviews: { ...plan.reviews, a: { sha256: hash } },
        }),
      /digest/,
    )
})

test('inspection enforces limits on independent names, reviews and routes', () => {
  const keys = Array.from({ length: 8 }, (_, i) => 'review' + i)
  const slots = keys.map((key) => key + '-external')
  const reviews = Object.fromEntries(keys.map((key) => [key, { sha256 }]))
  const links = Object.fromEntries(
    [...keys, ...slots].map((key, i) => [
      key,
      {
        from: endpoint(keys[i % 8]!, 'service' + i),
        to: { external: slots[i % 8] },
      },
    ]),
  )
  const max = { version: 1, reviews, external: slots, links }
  assert.deepEqual(parseComposition(max), max)
  for (const external of [
    [...slots, 'other'],
    ['dup', 'dup'],
    'ab',
    null,
    { length: 0 },
  ])
    assert.throws(
      () => parseComposition({ ...max, external }),
      /eight distinct names/,
    )
  for (const change of [
    { reviews: {} },
    { links: {} },
    { reviews: { ...reviews, extra: { sha256 } } },
    { links: { ...links, extra: link } },
  ])
    assert.throws(
      () => parseComposition({ ...max, ...change }),
      /composition size/,
    )
  // The endpoint key must preserve the boundary between the two names.
  const neighbors = {
    ...plan,
    reviews: { ...plan.reviews, ab: { sha256 } },
    links: {
      left: { ...link, from: endpoint('a', 'bc') },
      right: { ...link, from: endpoint('ab', 'c') },
    },
  }
  assert.deepEqual(parseComposition(neighbors), neighbors)
})

test('every edge in an inspected plan resolves to one unambiguous acyclic endpoint', () => {
  const inspect = (data: unknown) =>
    parseComposition({ ...plan, links: { data } })
  assert.throws(
    () => inspect({ ...link, to: endpoint('unknown') }),
    /Unknown review/,
  )
  assert.throws(
    () => inspect({ ...link, to: { external: 'missing' } }),
    /Unknown external service/,
  )
  assert.throws(
    () => parseComposition({ ...plan, external: ['b'] }),
    /Ambiguous/,
  )
  assert.throws(
    () => parseComposition({ ...plan, links: { one: link, two: link } }),
    /Duplicate service route/,
  )
  const depends = (key: string) => () =>
    parseComposition({
      ...plan,
      reviews: {
        ...plan.reviews,
        b: { sha256, dependsOn: [key] },
      },
    })
  assert.throws(depends('a'), /Cyclic review dependencies/)
  assert.throws(depends('missing'), /Unknown review dependency/)
})

test('health probes are optional exact local paths of at most 241 characters', () => {
  const inspect = (health: unknown) =>
    parseComposition({ ...plan, links: { data: { ...link, health } } })
  for (const health of [
    '/',
    '/0',
    '/api/_.x/health-1',
    '/a/Z',
    '/' + 'x'.repeat(240),
  ])
    assert.equal(inspect(health).links.data!.health, health)
  for (const health of [
    null,
    ['/ok'],
    '/x/'.padEnd(242, 'a'),
    'ok',
    '/a#',
    '/a/b?',
    '/a/b/',
    '/a/.b',
    '/a/b!b',
  ])
    assert.throws(() => inspect(health), /local health path/)
})
function stub(label: string, events: string[] = []) {
  const node = {
    sha256,
    state: 'idle' as Environment['state'],
    signal: new AbortController().signal,
    services: () => ['api'],
    async start() {
      events.push('start ' + label)
      node.state = 'ready'
    },
    async dispose() {
      events.push('dispose ' + label)
      node.state = 'disposed'
    },
  }
  return node
}
function pair() {
  const events: string[] = []
  const a = stub('a', events),
    b = stub('b', events)
  return {
    events,
    a,
    b,
    reviews: { a, b } as unknown as CompositionBindings['reviews'],
  }
}

test('all bindings must be independent, declared own values before startup', () => {
  const { events, reviews } = pair()
  const wrong = [
    { ...reviews, b: reviews.a },
    Object.assign(Object.create({ b: reviews.b }), { a: reviews.a }),
    { ...reviews, b: null },
    { ...reviews, b: { ...reviews.b, sha256: 'e'.repeat(64) } },
    { ...reviews, b: { ...reviews.b, state: 'starting' } },
  ]
  for (const value of wrong)
    assert.throws(
      () => createComposition(plan, { reviews: value }),
      /independent review matching [ab]/,
    )
  assert.throws(
    () =>
      createComposition(
        { ...plan, links: { data: { ...link, from: endpoint('a', 'web') } } },
        { reviews },
      ),
    /Undeclared composition service/,
  )
  const target = {
    signal: new AbortController().signal,
    expiresAt: Date.now() + 10000,
    fetch: async () => new Response('ok'),
  }
  for (const external of [
    undefined,
    {},
    Object.create({ slot: target }),
    { slot: { ...target, signal: null } },
    { slot: { ...target, fetch: 1 } },
    { slot: { ...target, expiresAt: 1.5 } },
  ])
    assert.throws(
      () =>
        createComposition(
          { ...plan, external: ['slot'] },
          { reviews, external },
        ),
      /Missing external binding for slot/,
    )
  assert.deepEqual(events, [])
})

test('startup order is stable, plans are immutable to readers, cleanup reports every failure once', async () => {
  const events: string[] = []
  const keys = ['z', 'q', 'p', 'a', 'b']
  const def = {
    ...plan,
    reviews: {
      ...Object.fromEntries(keys.map((k) => [k, { sha256 }])),
      a: { sha256, dependsOn: ['z', 'q'] },
    },
  }
  const reviews = Object.fromEntries(
    keys.map((k) => {
      const node = stub(k, events)
      if (['b', 'p'].includes(k))
        node.dispose = async () => {
          events.push('dispose ' + k)
          throw Error(k)
        }
      return [k, node as unknown as Environment]
    }),
  )
  const owner = new AbortController()
  const group = createComposition(def, { reviews, signal: owner.signal })
  assert.equal(getEventListeners(owner.signal, 'abort').length, 1)
  const displayed = group.plan
  assert.deepEqual(displayed, def)
  displayed.links.data!.to = endpoint('z')
  assert.deepEqual(group.plan, def)
  const first = group.start()
  assert.equal(group.start(), first)
  await first
  assert.equal(group.start(), first)
  const sequence = ['b', 'q', 'z', 'a', 'p']
  assert.deepEqual(
    events,
    sequence.map((k) => 'start ' + k),
  )
  const closed = group.dispose()
  assert.equal(closed, group.dispose())
  await assert.rejects(closed, (error: unknown) => {
    assert.ok(error instanceof AggregateError)
    assert.match(error.message, /Failed to dispose reviews/)
    assert.deepEqual(
      error.errors.map((e) => e.message),
      ['p', 'b'],
    )
    return true
  })
  assert.equal(getEventListeners(owner.signal, 'abort').length, 0)
  assert.deepEqual(
    events.slice(5),
    sequence.reverse().map((k) => 'dispose ' + k),
  )
  await assert.rejects(group.start(), /Composition unavailable/)
})

test('disposal before startup or between fulfilled starts cannot launch another review', async () => {
  for (const before of [true, false]) {
    const { events, reviews, b } = pair()
    const owner = new AbortController()
    const original = b.start
    b.start = async () => {
      await original()
      owner.abort()
    }
    const group = createComposition(plan, { reviews, signal: owner.signal })
    const starting = group.start()
    if (before) owner.abort()
    await assert.rejects(starting, { name: 'AbortError' })
    await group.dispose()
    assert.equal(group.state, 'disposed')
    assert.deepEqual(events, before ? [] : ['start b', 'dispose b'])
  }
})

test('a guest which fails or changes while another starts never becomes available', async () => {
  for (const late of [false, true]) {
    const { events, reviews, a, b } = pair()
    const broken = late ? a : b
    const original = broken.start
    broken.start = async () => {
      await original()
      b.state = 'failed'
    }
    const group = createComposition(plan, { reviews })
    await assert.rejects(group.start(), /Review unavailable/)
    assert.equal(group.state, 'failed')
    assert.deepEqual(
      events,
      late
        ? ['start b', 'start a', 'dispose a', 'dispose b']
        : ['start b', 'dispose b'],
    )
    await group.dispose()
  }
})
