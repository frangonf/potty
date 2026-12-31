import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import {
  prepareNetBirdLease,
  cleanupNetBirdLease,
  type NetBirdReceipt,
} from '../services/review-gateway/netbird-lease.ts'

const origin = 'https://management.invalid:33073'
const source = 'syntheticgateway'
const destination = 'syntheticservice'
const token = 'synthetic-management-token'
const policyId = 'onlythispolicy'
const address = '100.100.70.20'
function fixture() {
  const metadata = {
    version: 1,
    repository: 'test/app',
    pr: 7,
    sha: 'a'.repeat(40),
    digest: 'b'.repeat(64),
    bytes: 123,
    expiresAt: Date.now() + 90000,
    visibility: 'private',
  }
  const review = hash('sha256', JSON.stringify(metadata))
  const policy = {
    version: 1,
    origin: 'https://potty.invalid',
    services: [
      {
        id: 'notes',
        service: 'api',
        review,
        users: ['reviewer'],
        allowWrites: false,
        ttlSeconds: 60,
        path: '/api',
        target: { kind: 'netbird', address, port: 8000 },
        maxActive: 1,
        maxCalls: 50,
        timeoutMs: 1000,
        maxUpload: 128,
        maxDownload: 4096,
      },
    ],
  }
  const input = {
    managementOrigin: origin,
    metadata,
    serviceId: 'notes',
    gatewayPeer: source,
    gatewayAddress: '100.100.70.10',
    destinationPeer: destination,
    expiresAt: Date.now() + 30000,
  }
  return { input, policy }
}
type Remote = {
  name: string
  description: string
  id: string
  enabled: boolean
  rules: {
    name: string
    action: string
    enabled: boolean
    bidirectional: boolean
    protocol: string
    ports: string[]
    sourceResource: { id: string; type: string }
    destinationResource: { id: string; type: string }
  }[]
}
// No sockets, live account, DNS, authentication or actual peers. Record
// request shapes, never the supplied synthetic authentication header.
function lab(duration = 30000) {
  const { input, policy } = fixture()
  input.expiresAt = Date.now() + duration
  const draft = prepareNetBirdLease(policy, input)
  const calls: string[] = []
  const events: string[] = []
  const controller = new AbortController()
  let finished = false
  const state: {
    remote?: Remote
    receipt?: NetBirdReceipt
    other?: unknown
    wrongAddress?: boolean
    redirect?: boolean
    fail?: string
    badRead?: boolean
    returnedId?: string
    refusedDelete?: boolean
  } = {}
  async function send(req: Request) {
    assert.equal(req.credentials, 'omit')
    assert.equal(req.redirect, 'error')
    assert.equal(req.headers.get('authorization'), 'Token ' + token)
    const url = new URL(req.url)
    assert.equal(url.origin, origin)
    assert.equal(url.search, '')
    assert.equal(url.hash, '')
    const call = req.method + ' ' + url.pathname
    calls.push(call)
    const path = '/api/policies/' + policyId
    if (state.redirect) return Response.redirect('https://unrelated.invalid')
    if (state.fail === call) throw Error('do not leak ' + token)
    if (call === 'GET /api/peers') {
      return Response.json([
        {
          id: source,
          ip: input.gatewayAddress,
          connected: true,
          login_expired: false,
          accessible_peers_count: state.remote?.enabled ? 1 : 0,
        },
        {
          id: destination,
          ip: state.wrongAddress ? '100.100.99.99' : address,
          connected: true,
          login_expired: false,
          accessible_peers_count: 0,
        },
      ])
    }
    if (call === 'GET /api/policies') {
      return Response.json([
        ...(state.other ? [state.other] : []),
        ...(state.remote ? [state.remote] : []),
      ])
    }
    if (call === 'GET ' + path) {
      if (!state.remote) return new Response(null, { status: 404 })
      return Response.json(state.remote)
    }
    if (call === 'POST /api/policies' || call === 'PUT ' + path) {
      const remote = (await req.json()) as Remote
      events.push(remote.enabled ? 'enable' : 'reserve')
      assert.equal(remote.enabled, req.method === 'PUT')
      assert.deepEqual(remote.rules, [
        {
          name: remote.name,
          action: 'accept',
          enabled: true,
          bidirectional: false,
          protocol: 'tcp',
          ports: ['8000'],
          sourceResource: { type: 'peer', id: source },
          destinationResource: { type: 'peer', id: destination },
        },
      ])
      if (remote.enabled) assert.equal(state.receipt?.policyId, policyId)
      assert(!JSON.stringify(remote).includes(token))
      state.remote = {
        ...remote,
        id: state.returnedId ?? policyId,
      }
      // NetBird can return null group lists and an assigned rule ID.
      Object.assign(state.remote.rules[0]!, {
        sources: null,
        destinations: [],
        description: '',
        id: 'rule',
      })
      if (state.badRead && remote.enabled) state.wrongAddress = true
      return Response.json(state.remote)
    }
    if (call === 'DELETE ' + path) {
      events.push('delete')
      assert.ok(finished)
      if (state.refusedDelete)
        return new Response('refused ' + token, { status: 403 })
      state.remote = undefined
      return new Response(null, { status: 204 })
    }
    throw Error('Unexpected management operation')
  }
  const access = { managementOrigin: origin, token: () => token, send }
  const controls = {
    ...access,
    approval: draft.plan.approval,
    async persist(receipt: NetBirdReceipt) {
      state.receipt = structuredClone(receipt)
      events.push('persist')
    },
    fence: {
      approval: draft.plan.approval,
      expiresAt: input.expiresAt,
      signal: controller.signal,
      revoke() {
        events.push('revoke')
        finished = true
      },
    },
  }
  const cleanup = () =>
    cleanupNetBirdLease(state.receipt!, {
      ...access,
      approval: state.receipt!.cleanupApproval,
    })
  return { draft, controls, events, calls, state, controller, cleanup, input }
}

test('planning is offline, scoped to one private review, redacted, and easy to decline', async () => {
  const { draft, controls, calls } = lab()
  for (const secret of [source, destination, address, token, 'reviewer'])
    assert(!JSON.stringify(draft).includes(secret))
  assert.equal(draft.plan.serviceId, 'notes')
  assert.equal(draft.plan.port, 8000)
  for (const patch of [
    { approval: 'yes' },
    { managementOrigin: 'https://else.invalid' },
    { fence: { ...controls.fence, expiresAt: controls.fence.expiresAt + 1 } },
    { fence: { ...controls.fence, approval: 'other' } },
    { fence: { ...controls.fence, signal: AbortSignal.abort() } },
  ])
    await assert.rejects(draft.apply({ ...controls, ...patch }))
  assert.deepEqual(calls, [])
  const { input, policy } = fixture()
  for (const patch of [
    { metadata: { ...input.metadata, digest: 'c'.repeat(64) } },
    { serviceId: 'absent' },
    { gatewayPeer: destination },
    { gatewayAddress: address },
    { gatewayAddress: '127.0.0.1' },
    { destinationPeer: '../x' },
    { expiresAt: Date.now() },
    { expiresAt: Date.now() + 70000 },
    { managementOrigin: 'http://insecure.invalid' },
    { managementOrigin: 'https://bad.invalid/api' },
    { managementOrigin: 'https://user@else.invalid' },
  ])
    assert.throws(() => prepareNetBirdLease(policy, { ...input, ...patch }))
})

test('never update, persist or delete an ambiguous, reused or unsafe reservation ID', async () => {
  for (const patch of [
    { returnedId: '../another' },
    { returnedId: source },
    { returnedId: destination },
    { other: { enabled: false, id: policyId, name: 'unrelated' } },
  ]) {
    const { state, draft, controls, calls } = lab()
    Object.assign(state, patch)
    await assert.rejects(draft.apply(controls))
    assert.equal(state.receipt, undefined)
    assert.ok(calls.every((path) => !path.includes('policies/')))
  }
})

test('operator loss during journal persistence never enables the disabled reservation', async () => {
  const { draft, controls, controller, events } = lab()
  const saving = Promise.withResolvers<void>()
  const stalled = Promise.withResolvers<void>()
  controls.persist = async () => {
    saving.resolve()
    await stalled.promise
  }
  const pending = draft.apply(controls)
  await saving.promise
  controller.abort()
  await assert.rejects(pending)
  stalled.resolve()
  assert.deepEqual(events, ['reserve', 'revoke', 'delete'])
})

test('periodic management recheck cuts off the gateway on policy drift', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  const { draft, controls, state, events } = lab(59000)
  const lease = await draft.apply(controls)
  state.other = { id: 'someoneelse', enabled: true, name: 'Default' }
  t.mock.timers.tick(30000)
  assert.equal(await lease.closed, 'removed')
  assert.equal(lease.signal.aborted, true)
  assert.deepEqual(events.slice(-2), ['revoke', 'delete'])
})

test('bounded management replies and private token failures reveal no response data', async () => {
  for (const response of [
    new Response(token, { status: 401 }),
    new Response(token),
    new Response(new Uint8Array(512 * 1024 + 1), {
      headers: { 'Content-Type': 'application/json' },
    }),
    Response.json([{ id: source }]),
  ]) {
    const { draft, controls, events } = lab()
    controls.send = async () => response
    await assert.rejects(
      draft.apply(controls),
      (error) => !String(error).includes(token),
    )
    assert.deepEqual(events, ['revoke'])
  }
  const { draft, controls } = lab()
  controls.token = () => {
    throw Error(token)
  }
  await assert.rejects(
    draft.apply(controls),
    (error) => !String(error).includes(token),
  )
})

test('verified disabled reservation precedes activation, revoke precedes deletion, and cleanup can be repeated', async () => {
  const { draft, state, controls, events, calls, cleanup, input } = lab()
  input.destinationPeer = 'replacement'
  const lease = await draft.apply(controls)
  try {
    assert.ok(state.remote?.enabled)
    assert.deepEqual(events, ['reserve', 'persist', 'enable'])
    for (const secret of [source, destination, address, token, 'reviewer'])
      assert(!JSON.stringify(state.receipt).includes(secret))
    assert.ok(
      calls.every(
        (path) =>
          !path.includes(source) &&
          !path.includes(destination) &&
          !path.includes(token),
      ),
    )
    await assert.rejects(draft.apply(controls))
  } finally {
    await Promise.all([lease.close(), lease.close()])
  }
  assert.ok(lease.signal.aborted)
  assert.equal(await lease.closed, 'removed')
  assert.deepEqual(events, ['reserve', 'persist', 'enable', 'revoke', 'delete'])
  await cleanup()
  assert.equal(events.filter((x) => x === 'delete').length, 1)
})

test('ambiguous accounts, failed isolation and network failures cannot authorize policies', async () => {
  for (const patch of [
    { other: { enabled: true, name: 'Default' } },
    { other: {} },
    { wrongAddress: true },
    { redirect: true },
    { fail: 'GET /api/peers' },
  ]) {
    const { state, draft, controls, events } = lab()
    Object.assign(state, patch)
    await assert.rejects(
      draft.apply(controls),
      (e) => !String(e).includes(token),
    )
    assert.ok(!events.includes('reserve'))
    assert.ok(!events.includes('enable'))
  }
  for (const failure of ['persist', 'enable', 'readback']) {
    const { state, draft, controls, events } = lab()
    if (failure === 'persist')
      controls.persist = async () => {
        throw Error(token)
      }
    if (failure === 'enable') state.fail = 'PUT /api/policies/' + policyId
    if (failure === 'readback') state.badRead = true
    await assert.rejects(
      draft.apply(controls),
      (e) => !String(e).includes(token),
    )
    assert.deepEqual(events.slice(-2), ['revoke', 'delete'])
    assert.equal(state.remote, undefined)
  }
})

test('expiry and loss of the independent fence both cause immediate revocation', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 })
  for (const expiry of [true, false]) {
    const { draft, controller, controls, events } = lab()
    const lease = await draft.apply(controls)
    t.mock.timers.tick(29999)
    assert.equal(lease.signal.aborted, false)
    if (expiry) t.mock.timers.tick(1)
    else controller.abort()
    assert.equal(lease.signal.aborted, true)
    assert.equal(events.at(-1), 'revoke')
    assert.equal(await lease.closed, 'removed')
    assert.equal(events.at(-1), 'delete')
  }
})

test('restart recovery requires its own approved receipt and unchanged remote policy identity and destination', async () => {
  const { state, draft, controls, calls, cleanup } = lab()
  const lease = await draft.apply(controls)
  state.refusedDelete = true
  await lease.close()
  assert.equal(await lease.closed, 'manual-recovery')
  state.refusedDelete = false
  const receipt = state.receipt!
  const original = structuredClone(state.remote!)
  const before = calls.length
  for (const patch of [
    { policyId: 'foreign' },
    { policyId: '../wrong' },
    { managementOrigin: 'https://foreign.invalid' },
  ]) {
    state.receipt = { ...receipt, ...patch }
    await assert.rejects(cleanup())
  }
  assert.equal(calls.length, before)
  state.receipt = receipt
  for (const change of [
    { id: 'other' },
    { name: 'foreign' },
    { description: 'replacement' },
    ...[
      { bidirectional: true },
      { protocol: 'all' },
      { ports: ['8000', '9000'] },
      { sources: [{ id: 'all' }] },
      { destinationResource: { type: 'peer', id: 'other' } },
      { sourceResource: { type: 'peer', id: 'other' } },
    ].map((patch) => ({ rules: [{ ...original.rules[0]!, ...patch }] })),
  ]) {
    state.remote = { ...original, ...change }
    await assert.rejects(cleanup())
  }
  assert.ok(!calls.slice(before).some((call) => call.startsWith('DELETE')))
  state.remote = original
  await cleanup()
  assert.equal(state.remote, undefined)
})
