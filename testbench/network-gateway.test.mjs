import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createGateway } from '../packages/network/server.mjs'
import { postResponses } from '../packages/network/fetch.mjs'

async function setup(t, upstream, options = {}) {
  const server = createServer((req, res) => gw.handle(req, res))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  const gw = createGateway({ origin, upstream, ...options })
  t.after(() => {
    gw.close()
    server.close()
    server.closeAllConnections()
  })
  function send(body = '{}', headers = {}, changes = {}) {
    return fetch(origin + (changes.path || gw.network.endpoint), {
      method: changes.method || 'POST',
      headers: {
        Origin: origin,
        Authorization: 'Bearer ' + gw.network.token,
        'Content-Type': 'application/json',
        ...headers,
      },
      body,
    })
  }
  return { gw, origin, send }
}
test('host rejects mismatched origins, keys, request types and paths before provider calls', async (t) => {
  let calls = 0
  const { send, gw } = await setup(t, async () => {
    calls++
    return Response.json({ ok: true })
  })
  for (const headers of [
    { Origin: 'http://localhost:8123' },
    { Origin: 'null' },
    { Authorization: 'Bearer bad' },
    { 'Content-Type': 'text/plain' },
    { 'Content-Encoding': 'br' },
  ])
    assert.ok((await send('{}', headers)).status >= 400)
  for (const changes of [
    { method: 'PUT' },
    { path: '/potty/v1/responses?url=other' },
    { path: '/' },
  ])
    assert.ok((await send('{}', {}, changes)).status >= 400)
  for (const body of ['null', '[]', '{'])
    assert.equal((await send(body)).status, 400)
  assert.equal(calls, 0)
  gw.close()
  assert.equal((await send()).status, 403)
})
test('browser to loopback forwards JSON and streams before upstream completion, with a finite quota', async (t) => {
  const end = Promise.withResolvers()
  const { gw, origin, send } = await setup(
    t,
    async (data) => {
      assert.deepEqual(data, { input: 'ok' })
      return new Response(
        new ReadableStream({
          async start(c) {
            c.enqueue(new TextEncoder().encode('early'))
            await end.promise
            c.enqueue(new TextEncoder().encode('late'))
            c.close()
          },
        }),
        {
          headers: {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Set-Cookie': 'should-not-leak',
          },
        },
      )
    },
    { maxRequests: 1 },
  )
  const result = await postResponses(
    gw.network,
    new TextEncoder().encode('{"input":"ok"}'),
    undefined,
    origin,
    (url, init) =>
      fetch(url, { ...init, headers: { ...init.headers, Origin: origin } }),
  )
  assert.equal(result.headers.has('set-cookie'), false)
  const reader = result.body.getReader()
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'early')
  end.resolve()
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'late')
  assert.equal((await reader.read()).done, true)
  assert.equal((await send()).status, 429)
  assert.equal(gw.stats().requests, 1)
  assert.equal(gw.stats().bytesOut, 9)
})
test('host hides error bodies and never follows upstream redirects', async (t) => {
  let count = 0
  const { send } = await setup(
    t,
    async () =>
      new Response('private debug details', { status: count++ ? 302 : 401 }),
  )
  for (const expected of [401, 502]) {
    const result = await send()
    assert.equal(result.status, expected)
    assert.equal(await result.text(), '')
  }
})
test('gateway aborts provider requests when revoked', async (t) => {
  const started = Promise.withResolvers()
  const { gw, send } = await setup(t, async (_, signal) => {
    started.resolve(signal)
    await once(signal, 'abort')
    throw Error('revoked')
  })
  const request = send().catch(() => null)
  const signal = await started.promise
  gw.close()
  assert.ok(signal.aborted)
  await request
})
