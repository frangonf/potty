import assert from 'node:assert/strict'
import { hash, randomBytes } from 'node:crypto'
import { test } from 'node:test'
import { once } from 'node:events'
import type { NetBackend } from 'unkernel/web'
import {
  listReviewEgress,
  openReviewEgress,
  type EgressGrant,
} from '../packages/session/src/review-egress.ts'
import { requestInfo } from '../packages/network/src/connect-wire.ts'
import { createReviewEgress } from '../packages/session/src/review-egress-backend.ts'

const key = () => randomBytes(32).toString('base64url')
const host = 'weather.egress.invalid'
function profile() {
  const sha256 = hash('sha256', 'synthetic')
  const expiry = Date.now() + 60_000
  const metadata = JSON.stringify({
    version: 1,
    repository: 'test/project',
    pr: 7,
    sha: 'a'.repeat(40),
    digest: sha256,
    bytes: 9,
    expiresAt: expiry,
    visibility: 'private',
  })
  const review = hash('sha256', metadata)
  const revision = key()
  const rule = {
    revision,
    id: 'weather',
    service: 'egress',
    kind: 'https',
    path: '/public',
    allowWrites: false,
    ttlSeconds: 60,
  }
  const ticket = key()
  let calls = 0,
    closed = 0
  const pending = Promise.withResolvers<AbortSignal>()
  async function send(url: string, init: RequestInit) {
    assert.equal(init.mode, 'same-origin')
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'same-origin')
    if (url === '/reviews/' + review + '.json') return new Response(metadata)
    const headers = new Headers(init.headers)
    assert.equal(headers.get('x-potty-review'), review)
    if (url === '/review-gateway/list')
      return Response.json([
        { ...rule, kind: 'netbird' },
        { ...rule, service: 'api' },
        { ...rule, allowWrites: true },
        rule,
      ])
    if (url === '/review-gateway/open') {
      assert.equal(headers.get('x-potty-offer'), revision)
      assert.equal(headers.get('x-potty-writes'), 'no')
      return new Response(null, {
        status: 204,
        headers: { 'x-potty-grant': ticket, 'x-potty-expires': String(expiry) },
      })
    }
    assert.equal(headers.get('x-potty-grant'), ticket)
    if (url === '/review-gateway/close') {
      closed++
      return new Response(null, { status: 204 })
    }
    assert.equal(url, '/review-gateway/call')
    calls++
    const path = headers.get('x-potty-path')
    assert.deepEqual([...headers.keys()].sort(), [
      'x-potty-grant',
      'x-potty-method',
      'x-potty-path',
      'x-potty-review',
      'x-potty-type',
    ])
    assert.equal(headers.get('x-potty-type'), '')
    if (path === '/public/wait') {
      pending.resolve(init.signal!)
      await once(init.signal!, 'abort')
      throw Error('private upstream error')
    }
    return new Response(path, {
      headers: {
        'x-potty-status': '200',
        'x-potty-type': 'text/plain',
        'set-cookie': 'do-not-forward',
      },
    })
  }
  async function approve() {
    const offers = await listReviewEgress(review, { send })
    assert.deepEqual(offers, [
      { id: 'weather', host, path: '/public', ttlSeconds: 60 },
    ])
    return openReviewEgress(review, offers[0]!, { send })
  }
  return {
    sha256,
    review,
    approve,
    send,
    pending: pending.promise,
    calls: () => calls,
    closed: () => closed,
  }
}

function transfer(grant: EgressGrant) {
  const channel = grant.take()
  return structuredClone(
    { channel, host: grant.host, path: grant.path, expiresAt: grant.expiresAt },
    { transfer: [channel] },
  )
}

function get(backend: NetBackend, request: string, port = 80, address = host) {
  const finished = Promise.withResolvers<string>()
  let text = ''
  const conn = backend.connect(
    { host: address, port },
    {
      onConnect() {
        const bytes = new TextEncoder().encode(request)
        conn.write(bytes.subarray(0, 7))
        conn.write(bytes.subarray(7))
      },
      onData(bytes) {
        text += new TextDecoder().decode(bytes)
      },
      onDrain() {},
      onEnd() {},
      onClose(error) {
        finished.resolve(error ? 'denied' : text)
      },
    },
  )
  return finished.promise
}
const request = (path: string, method = 'GET', authority = host) =>
  method +
  ' ' +
  path +
  ' HTTP/1.1\r\nHost: ' +
  authority +
  '\r\nAuthorization: dropped\r\nCookie: dropped\r\nContent-Type: ignored\r\n\r\n'

test('Only dedicated read-only HTTPS offers can issue one-use, review-bound guest capabilities', async (t) => {
  const lab = profile()
  const options = { send: lab.send }
  const [offer] = await listReviewEgress(lab.review, options)
  assert.ok(offer && Object.isFrozen(offer))
  await assert.rejects(openReviewEgress(lab.review, { ...offer }, options))
  await assert.rejects(openReviewEgress('1'.repeat(64), offer, options))
  await assert.rejects(
    openReviewEgress(lab.review, offer, {
      send: async () => new Response('{}'),
    }),
  )
  const grant = await lab.approve()
  t.after(() => grant.close())
  assert.equal(grant.sha256, lab.sha256)
  const input = transfer(grant)
  assert.throws(() => grant.take())
  const layer = createReviewEgress()
  t.after(() => layer.revoke())
  assert.throws(() => layer.attach({ ...input, host: 'localhost' }))
  assert.throws(() => layer.attach({ ...input, expiresAt: Date.now() - 1 }))
  assert.throws(() => layer.attach({ ...input, path: '/public/../other' }))
  layer.attach(input)
  assert.throws(() => layer.attach(input))
  await grant.close()
  assert.equal(lab.closed(), 1)
})

test('Unkernel synthetic route filters methods, paths, headers, ports and names with no transport fallback', async (t) => {
  const lab = profile()
  const layer = createReviewEgress()
  const net = layer.backend
  const grant = await lab.approve()
  t.after(() => grant.close())
  t.after(() => layer.revoke())
  await assert.rejects(net.lookup(host))
  layer.attach(transfer(grant))
  assert.equal(net.udp, undefined)
  assert.equal(net.ping, undefined)
  await assert.rejects(net.lookup('other.invalid'))
  const [ip] = await net.lookup(host)
  assert.ok(ip)
  const path = '/public/forecast?city=123'
  assert.equal(grant.requestCount, 0)
  const response = await get(net, request(path), 80, ip)
  assert.match(response, /^HTTP\/1.1 200/)
  assert.ok(response.includes(path))
  assert.doesNotMatch(response, /do-not-forward|cookie|dropped/i)
  assert.match(await get(net, request(path, 'HEAD')), /^HTTP\/1.1 200/)
  for (const other of [
    '/private',
    '/publicity',
    '//other.invalid/public',
    '/public/../public',
    '/public/%2f',
    '/public/%2e%2e/public',
    '/public/a\\b',
    'http://other.invalid/public',
    '/public#fragment',
    '/public//a',
    '/public?next=https://other.invalid',
  ])
    assert.equal(await get(net, request(other)), 'denied', other)
  for (const invalid of [
    request(path, 'POST'),
    request(path, 'GET', 'elsewhere.invalid'),
    request(path, 'GET', host + '\r\nHost: ' + host),
    request(path, 'GET', host + '\r\nTransfer-Encoding: chunked'),
    request(path, 'GET', host + '\r\nLarge: ' + 'A'.repeat(16384)),
    request(path) + request(path),
  ])
    assert.equal(await get(net, invalid), 'denied')
  assert.equal(await get(net, request(path), 443), 'denied')
  assert.equal(await get(net, request(path), 80, '127.0.0.1'), 'denied')
  assert.equal(lab.calls(), 2)
  assert.equal(grant.requestCount, 2)
})

for (const initiator of ['host', 'guest'])
  test(
    initiator +
      ' revocation interrupts an active reply and denies later connections',
    async (t) => {
      const lab = profile()
      const layer = createReviewEgress()
      const grant = await lab.approve()
      t.after(() => grant.close())
      t.after(() => layer.revoke())
      layer.attach(transfer(grant))
      const reply = get(layer.backend, request('/public/wait'))
      const signal = await lab.pending
      if (initiator === 'host') await grant.close()
      else layer.revoke()
      assert.equal(await reply, 'denied')
      if (!signal.aborted) await once(signal, 'abort')
      assert.ok(signal.aborted)
      await assert.rejects(layer.backend.lookup(host))
      assert.equal(await get(layer.backend, request('/public/wait')), 'denied')
      assert.equal(lab.calls(), 1)
      await grant.close()
      assert.equal(lab.closed(), 1)
    },
  )

test('Four open requests occupy the grant, expiry aborts all, and a retired device cannot be reused', async (t) => {
  const lab = profile()
  const layer = createReviewEgress()
  const grant = await lab.approve()
  t.after(() => grant.close())
  t.after(() => layer.revoke())
  const input = transfer(grant)
  layer.attach({ ...input, expiresAt: Date.now() + 200 })
  const pending = Array.from({ length: 4 }, () =>
    get(layer.backend, request('/public/wait')),
  )
  const fifth = await get(layer.backend, request('/public/value'))
  assert.equal(fifth, 'denied')
  assert.deepEqual(await Promise.all(pending), Array(4).fill('denied'))
  assert.ok(lab.calls() <= 4)
  await assert.rejects(layer.backend.lookup(host))
  layer.backend.close!()
  const next = await lab.approve()
  t.after(() => next.close())
  assert.throws(() => layer.attach(transfer(next)))
})

test('The trusted host rechecks paths and methods on direct worker messages', async (t) => {
  const lab = profile()
  const grant = await lab.approve()
  t.after(() => grant.close())
  const worker = grant.take()
  t.after(() => worker.close())
  for (const [method, path] of [
    ['GET', '/other'],
    ['POST', '/public'],
    ['HEAD', '/public/../other'],
  ]) {
    const { port1, port2 } = new MessageChannel()
    try {
      const result = once(port1, 'message')
      worker.postMessage({ method, path, headers: [], body: null }, [port2])
      assert.deepEqual((await result)[0], { error: 'Denied request' })
    } finally {
      port1.close()
    }
  }
  assert.equal(lab.calls(), 0)
})

test('A connection never turns an unreadable or consumed upload into an empty write', async () => {
  const write = () =>
    new Request('http://localhost/api', { method: 'POST', body: 'note' })
  assert.equal(requestInfo(write(), true).method, 'POST')
  // Firefox has no Request.body property.
  const opaque = Object.defineProperty(write(), 'body', { value: undefined })
  assert.throws(() => requestInfo(opaque, true), /body unavailable/)
  const used = write()
  await used.text()
  assert.throws(() => requestInfo(used, true), /body unavailable/)
  const read = Object.defineProperty(
    new Request('http://localhost/api'),
    'body',
    { value: undefined },
  )
  assert.equal(requestInfo(read, false).method, 'GET')
})
