import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request, type RequestListener } from 'node:http'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { startConnection } from '../apps/cli/src/connect.ts'
import { inspectPairing, pairService } from '../packages/network/src/connect.ts'
import { slots } from '../packages/network/src/connect-wire.ts'

const origin = 'http://127.0.0.1:50001'
const clientOrigin = 'http://localhost:5173'
const other = 'http://127.0.0.1:50002'
const shared = { mode: 'share', origin } as const
const connected = { mode: 'connect', origin, clientOrigin, port: 0 } as const

// Node's fetch has no page origin. Real browser preflights run separately.
function browser(t: TestContext, page = origin) {
  const request = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    if (!headers.has('origin')) headers.set('origin', page)
    return request(url, { ...init, headers })
  })
}

async function listen(t: TestContext, serve: RequestListener) {
  const server = createServer(serve)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return address.port
}

const guest = (path: string, init?: RequestInit) =>
  new Request('http://localhost' + path, init)

test('a guest grant rejects a foreign host, wrong client, missing secret and replay', async (t) => {
  browser(t)
  const bridge = await startConnection(connected)
  t.after(bridge.close)
  const info = inspectPairing(bridge.code)
  assert.equal(info.origin, origin)
  assert.equal(info.clientOrigin, clientOrigin)
  assert.equal(info.mode, 'connect')
  assert.equal(info.port, bridge.port)
  assert.equal('ticket' in info, false)
  const endpoint = 'http://127.0.0.1:' + bridge.port + '/notes?q=3'
  const headers = { origin: clientOrigin, 'x-potty-key': bridge.clientKey! }
  assert.notEqual((await fetch(endpoint, { headers })).status, 200)
  let calls = 0
  let observed: Request | undefined
  const serve = async (request: Request) => {
    calls++
    observed = request
    return new Response(await request.bytes(), {
      status: 201,
      headers: {
        'Set-Cookie': 'leak=1',
        'Content-Type': 'application/octet-stream',
      },
    })
  }
  await assert.rejects(pairService(bridge.code))
  const link = await pairService(bridge.code, { serve })
  t.after(link.close)
  await assert.rejects(pairService(bridge.code, { serve }))
  const foreign = request(endpoint, {
    headers: { ...headers, host: 'bad.example.invalid' },
  })
  const answer = once(foreign, 'response')
  foreign.end()
  const [refused] = await answer
  assert.equal(refused.statusCode, 403)
  refused.resume()
  for (const bad of [{ ...headers, origin: other }, { origin: clientOrigin }]) {
    const denied = await fetch(endpoint, { method: 'DELETE', headers: bad })
    assert.equal(denied.status, 403)
    assert.equal(denied.headers.get('access-control-allow-origin'), null)
  }
  assert.equal(calls, 0)
  const body = Uint8Array.of(0, 249, 19, 255)
  const result = await fetch(endpoint, {
    method: 'POST',
    headers: {
      ...headers,
      cookie: 'a=b',
      authorization: 'Bearer test',
      'content-type': 'application/octet-stream',
    },
    body,
  })
  assert.equal(result.status, 201)
  assert.equal(result.headers.get('access-control-allow-origin'), clientOrigin)
  assert.equal(result.headers.get('set-cookie'), null)
  assert.deepEqual(await result.bytes(), body)
  assert.equal(calls, 1)
  assert.equal(observed?.url, 'http://localhost/notes?q=3')
  assert.deepEqual(
    [...observed!.headers],
    [['content-type', 'application/octet-stream']],
  )
  link.close()
  await bridge.closed
  await assert.rejects(fetch(endpoint, { headers }))
})

test('only the configured host origin can consume the single-use invitation', async (t) => {
  browser(t, other)
  const helper = await startConnection(connected)
  t.after(helper.close)
  await assert.rejects(
    pairService(helper.code, { serve: async () => new Response() }),
  )
})

test('stopping a local frontend connection cancels a live guest response', async (t) => {
  browser(t)
  const helper = await startConnection(connected)
  t.after(helper.close)
  const cancelled = Promise.withResolvers<void>()
  const controller = new AbortController()
  const link = await pairService(helper.code, {
    signal: controller.signal,
    async serve(request) {
      request.signal.addEventListener('abort', () => cancelled.resolve())
      return new Response(
        new ReadableStream({
          start(out) {
            out.enqueue(new Uint8Array(180000).fill(17))
          },
        }),
      )
    },
  })
  t.after(link.close)
  const response = await fetch('http://127.0.0.1:' + helper.port, {
    headers: { origin: clientOrigin, 'x-potty-key': helper.clientKey! },
  })
  const reader = response.body!.getReader()
  assert.equal((await reader.read()).value?.[0], 17)
  controller.abort()
  await Promise.all([link.closed, helper.closed, cancelled.promise])
  await assert.rejects(async () => {
    while (!(await reader.read()).done) {}
  })
})

test('local service grants select one port, restrict methods, strip credentials and never follow redirects', async (t) => {
  browser(t)
  let hits = 0
  let path = ''
  let credentials = false
  const port = await listen(t, (req, res) => {
    hits++
    path = req.url!
    credentials = !!(
      req.headers.authorization ||
      req.headers.cookie ||
      req.headers['x-potty-key']
    )
    if (path === '/redirect') {
      res.writeHead(302, { location: '/should-not-run' })
      res.end()
      return
    }
    res.setHeader('Set-Cookie', 'private=1')
    res.setHeader('Content-Type', 'application/json')
    res.end('{"ok":1}')
  })
  const helper = await startConnection({ ...shared, port })
  t.after(helper.close)
  await assert.rejects(
    pairService(helper.code, { serve: async () => new Response() }),
  )
  const link = await pairService(helper.code)
  t.after(link.close)
  const send = link.fetch!
  await assert.rejects(send(new Request('http://localhost:1234/a')))
  await assert.rejects(send(guest('//other.test/')))
  await assert.rejects(send(guest('/write', { method: 'PUT', body: 'no' })))
  assert.equal(hits, 0)
  const r = await send(
    guest('/v?untrusted=http://other.test/', {
      headers: {
        cookie: 'private=secret',
        authorization: 'Bearer test',
        'x-potty-key': 'reserved',
      },
    }),
  )
  assert.deepEqual(await r.json(), { ok: 1 })
  assert.equal(r.headers.get('set-cookie'), null)
  assert.equal(path, '/v?untrusted=http://other.test/')
  assert.equal(credentials, false)
  await assert.rejects(send(guest('/redirect')))
  assert.equal(hits, 2)
  link.close()
  await helper.closed
  await assert.rejects(send(guest('/')))
})

test('share allows an explicitly authorized write and rejects oversized uploads before dispatch', async (t) => {
  browser(t)
  let writes = 0
  const port = await listen(t, (req, res) => {
    writes++
    res.writeHead(202, { 'Content-Type': 'application/octet-stream' })
    req.pipe(res)
  })
  const helper = await startConnection({ ...shared, port, allowWrites: true })
  t.after(helper.close)
  const link = await pairService(helper.code)
  t.after(link.close)
  const send = link.fetch!
  const body = new Uint8Array(145000).fill(237)
  const r = await send(guest('/data', { method: 'PATCH', body }))
  assert.equal(r.status, 202)
  assert.deepEqual(await r.bytes(), body)
  await assert.rejects(
    send(
      guest('/huge', {
        method: 'POST',
        body: new Uint8Array(8 * 1024 * 1024 + 1),
      }),
    ),
  )
  assert.equal(writes, 1)
})

test(
  'expiry interrupts an active local backend response and disables the old fetch handle',
  { timeout: 5000 },
  async (t) => {
    browser(t)
    const disconnected = Promise.withResolvers<void>()
    const port = await listen(t, (_, res) => {
      res.on('close', () => disconnected.resolve())
      res.write('started')
    })
    const helper = await startConnection({ ...shared, port, ttl: 1 })
    t.after(helper.close)
    const link = await pairService(helper.code)
    t.after(link.close)
    const response = await link.fetch!(guest('/stream'))
    const reader = response.body!.getReader()
    assert.equal((await reader.read()).done, false)
    await Promise.all([helper.closed, link.closed, disconnected.promise])
    await assert.rejects(reader.read())
    await assert.rejects(link.fetch!(guest('/stream')))
  },
)

test('reject invalid addresses and stale or malformed invitations', async () => {
  for (const invalid of [
    'null',
    'https://user@a.test',
    'http://example.test',
    origin + '/path',
  ])
    await assert.rejects(
      startConnection({ ...shared, origin: invalid, port: 8000 }),
    )
  for (const port of [0, -1, 80, 99999, NaN])
    await assert.rejects(startConnection({ ...shared, port }))
  await assert.rejects(
    startConnection({ ...connected, clientOrigin: 'https://example.test' }),
  )
  for (const ttl of [0, -1, 3601, NaN])
    await assert.rejects(startConnection({ ...connected, ttl }))
  for (const input of [
    '',
    'http://127.0.0.1:8000/',
    'potty1.invalid',
    'x'.repeat(5000),
  ])
    assert.throws(() => inspectPairing(input))
})

test('trusted developer proxy forwards same-origin API calls without exposing the frontend key', async (t) => {
  const { createDevProxy } =
    await import('../packages/network/src/connect-proxy.ts')
  let proxy: ReturnType<typeof createDevProxy>
  const port = await listen(t, (req, res) =>
    proxy(req, res, () => res.end('ordinary page')),
  )
  const frontend = 'http://127.0.0.1:' + port
  const helper = await startConnection({ ...connected, clientOrigin: frontend })
  t.after(helper.close)
  browser(t)
  let calls = 0
  const link = await pairService(helper.code, {
    async serve(request) {
      calls++
      assert.equal(request.headers.has('x-potty-key'), false)
      return new Response('<script>untrusted</script>', {
        headers: { 'content-type': 'text/html' },
      })
    },
  })
  t.after(link.close)
  proxy = createDevProxy({
    origin: frontend,
    port: helper.port,
    key: helper.clientKey!,
  })
  assert.equal(
    await (await fetch(frontend + '/assets')).text(),
    'ordinary page',
  )
  const headers = { 'x-potty-proxy': '1', origin: frontend }
  for (const bad of [{ origin: frontend }, { ...headers, origin: other }])
    assert.equal(
      (await fetch(frontend + '/api/notes', { headers: bad })).status,
      403,
    )
  assert.equal(calls, 0)
  const result = await fetch(frontend + '/api/notes', { headers })
  assert.equal(result.headers.get('x-content-type-options'), 'nosniff')
  assert.match(result.headers.get('content-security-policy')!, /sandbox/)
  assert.equal(result.headers.has('x-potty-key'), false)
  assert.equal(await result.text(), '<script>untrusted</script>')
  assert.equal(calls, 1)
})

const eventType = 'text/event-stream'
const toBytes = (text: string) => new TextEncoder().encode(text)
const fromBytes = (bytes?: Uint8Array) => new TextDecoder().decode(bytes)

async function development(
  t: TestContext,
  serve: (request: Request) => Promise<Response>,
) {
  const { createDevProxy } =
    await import('../packages/network/src/connect-proxy.ts')
  let proxy: ReturnType<typeof createDevProxy>
  const port = await listen(t, (req, res) =>
    proxy(req, res, () => res.end('ordinary page')),
  )
  const frontend = 'http://127.0.0.1:' + port
  const helper = await startConnection({ ...connected, clientOrigin: frontend })
  t.after(helper.close)
  browser(t)
  const link = await pairService(helper.code, { serve })
  t.after(link.close)
  const options = {
    origin: frontend,
    port: helper.port,
    key: helper.clientKey!,
  }
  function mount(eventSourcePaths?: readonly string[]) {
    proxy = createDevProxy({ ...options, eventSourcePaths })
  }
  mount()
  return { frontend, mount, helper, link }
}

test('the developer proxy delivers request bodies for every write method', async (t) => {
  const { frontend } = await development(
    t,
    async (request) =>
      new Response(request.method + ' ' + (await request.text())),
  )
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'])
    for (const body of ['{"id":7}', undefined]) {
      const response = await fetch(frontend + '/api/notes', {
        method,
        body,
        headers: { origin: frontend, 'X-Potty-Proxy': '1' },
      })
      assert.equal(response.status, 200, method)
      assert.equal(await response.text(), method + ' ' + (body ?? ''))
    }
})

test(
  'the proxy flushes headers before data and cancels an open guest stream without revoking the grant',
  { timeout: 6000 },
  async (t) => {
    const cancelled = Promise.withResolvers<void>()
    const aborted = Promise.withResolvers<void>()
    let output: ReadableStreamDefaultController<Uint8Array>
    const { frontend } = await development(t, async (req) => {
      if (req.url.endsWith('/ping')) return new Response('ok')
      req.signal.addEventListener('abort', () => aborted.resolve())
      return new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            output = c
          },
          cancel() {
            cancelled.resolve()
          },
        }),
        { headers: { 'content-type': eventType, 'set-cookie': 'blocked=1' } },
      )
    })
    const headers = { origin: frontend, 'X-Potty-Proxy': '1' }
    const response = await fetch(frontend + '/api/events', {
      headers,
      signal: AbortSignal.timeout(3000),
    })
    assert.equal(response.headers.get('content-type'), eventType)
    assert.equal(response.headers.has('set-cookie'), false)
    const reader = response.body!.getReader()
    for (const text of ['data: first\n\n', 'data: second\n\n']) {
      output!.enqueue(toBytes(text))
      assert.equal(fromBytes((await reader.read()).value), text)
    }
    await reader.cancel()
    await Promise.all([cancelled.promise, aborted.promise])
    assert.equal(
      await (await fetch(frontend + '/api/ping', { headers })).text(),
      'ok',
    )
  },
)

test(
  'EventSource needs a configured exact API route and complete same-origin fetch metadata',
  { timeout: 6000 },
  async (t) => {
    const calls: Request[] = []
    const { frontend, mount } = await development(t, async (req) => {
      calls.push(req)
      return new Response('data: ok\n\n', {
        headers: { 'content-type': eventType },
      })
    })
    const metadata = {
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'cors',
      'sec-fetch-dest': 'empty',
      accept: eventType,
      'last-event-id': 'note-3',
    }
    async function send(
      headers: Record<string, string | undefined>,
      path = '/api/events',
      method = 'GET',
    ) {
      const req = request(frontend + path, { headers, method })
      const response = once(req, 'response')
      req.end()
      const [res] = await response
      res.resume()
      return res.statusCode
    }
    assert.equal(await send(metadata), 403)
    for (const path of [
      '/admin',
      '/api/../key',
      '/api/*',
      '/api/events?key=value',
      '/api/%2e/events',
    ])
      assert.throws(() => mount([path]))
    mount(['/api/events'])
    for (const change of [
      { origin: other },
      { origin: 'null' },
      { host: 'untrusted.invalid' },
      { 'sec-fetch-site': 'cross-site', origin: frontend },
      { 'sec-fetch-site': 'same-site' },
      { 'sec-fetch-site': '' },
      { 'sec-fetch-mode': 'no-cors' },
      { 'sec-fetch-mode': 'navigate' },
      { 'sec-fetch-dest': 'document' },
      { 'sec-fetch-dest': 'image' },
      { accept: '*/*' },
      { 'x-potty-proxy': 'wrong' },
    ])
      assert.equal(await send({ ...metadata, ...change }), 403)
    for (const path of ['/api/other', '/api/events?anything', '/api/events/'])
      assert.equal(await send(metadata, path), 403)
    assert.equal(await send(metadata, '/api/events', 'POST'), 403)
    assert.equal(
      await send({ ...metadata, 'last-event-id': 'x'.repeat(257) }),
      400,
    )
    assert.equal(calls.length, 0)
    assert.equal(
      await send({
        ...metadata,
        cookie: 'blocked=1',
        authorization: 'Bearer blocked',
      }),
      200,
    )
    assert.equal(calls.length, 1)
    assert.deepEqual(
      [...calls[0]!.headers],
      [
        ['accept', eventType],
        ['last-event-id', 'note-3'],
      ],
    )
  },
)

test(
  'guest delivery allows a single unacknowledged 64 KiB chunk',
  { timeout: 6000 },
  async (t) => {
    let pulls = 0
    const bytes = new Uint8Array(2 * 65536 + 7).fill(91)
    const { frontend } = await development(
      t,
      async () =>
        new Response(
          new ReadableStream<Uint8Array>(
            {
              pull(c) {
                if (!pulls++) c.enqueue(bytes)
                else c.close()
              },
            },
            { highWaterMark: 0 },
          ),
        ),
    )
    const actual = globalThis.fetch
    const sizes: number[] = []
    const waiting = Promise.withResolvers<void>()
    const allow = Promise.withResolvers<void>()
    t.after(() => allow.resolve())
    t.mock.method(
      globalThis,
      'fetch',
      async (url: string, init: RequestInit) => {
        const response = await actual(url, init)
        if (url.endsWith('/data')) {
          sizes.push((init.body as Uint8Array).byteLength)
          if (sizes.length === 1) {
            waiting.resolve()
            await allow.promise
          }
        }
        return response
      },
    )
    const response = await fetch(frontend + '/api/body', {
      headers: { origin: frontend, 'X-Potty-Proxy': '1' },
    })
    await waiting.promise
    assert.deepEqual(sizes, [65536])
    assert.equal(pulls, 1)
    allow.resolve()
    assert.deepEqual(await response.bytes(), bytes)
    assert.deepEqual(sizes, [65536, 65536, 7])
    assert.equal(pulls, 2)
  },
)

test('waiting requests take freed slots in order, with a bounded queue and wait', async () => {
  const { signal } = new AbortController()
  const pool = slots(1, 2)
  const first = await pool.take(signal)
  const order: number[] = []
  const second = pool.take(signal).then((leave) => (order.push(2), leave))
  const third = pool.take(signal).then((leave) => (order.push(3), leave))
  await assert.rejects(pool.take(signal), /Too many waiting/)
  first()
  first()
  const leave = await second
  await sleep(5)
  assert.deepEqual(order, [2])
  await assert.rejects(pool.take(signal, 5), /timed out/)
  leave()
  ;(await third)()
  assert.deepEqual(order, [2, 3])
  assert.equal(pool.full, false)
})

test('a frontend that loads more than four resources at once gets all of them', async (t) => {
  browser(t)
  const helper = await startConnection(connected)
  t.after(helper.close)
  let active = 0
  let peak = 0
  const link = await pairService(helper.code, {
    async serve(request) {
      peak = Math.max(peak, ++active)
      await sleep(20)
      active--
      return new Response(new URL(request.url).pathname)
    },
  })
  t.after(link.close)
  const headers = { origin: clientOrigin, 'x-potty-key': helper.clientKey! }
  const paths = Array.from({ length: 10 }, (_, i) => '/asset/' + i)
  const replies = await Promise.all(
    paths.map(async (path) =>
      (
        await fetch('http://127.0.0.1:' + helper.port + path, { headers })
      ).text(),
    ),
  )
  assert.deepEqual(replies, paths)
  assert.equal(peak, 4)
})

test(
  'unread shared responses retain their slots and discard queued bytes upon revocation',
  { timeout: 6000 },
  async (t) => {
    browser(t)
    const port = await listen(t, (_, res) => res.end('queued'))
    const helper = await startConnection({ ...shared, port })
    t.after(helper.close)
    const link = await pairService(helper.code)
    t.after(link.close)
    const send = () => link.fetch!(guest('/queued'))
    const responses = await Promise.all([send(), send(), send(), send()])
    const abandoned = new AbortController()
    const cancelled = link.fetch!(
      guest('/queued', { signal: abandoned.signal }),
    )
    const next = send()
    abandoned.abort()
    await assert.rejects(cancelled)
    const early = await Promise.race([next, sleep(50, 'waiting')])
    assert.equal(early, 'waiting')
    await responses[0]!.body!.cancel()
    assert.equal(await (await next).text(), 'queued')
    assert.equal(await responses[1]!.text(), 'queued')
    const head = await link.fetch!(guest('/queued', { method: 'HEAD' }))
    assert.equal(head.body, null)
    const refill = [await send(), await send()]
    const late = send()
    link.close()
    await link.closed
    await assert.rejects(late)
    for (const response of refill) await assert.rejects(response.text())
    await assert.rejects(responses[2]!.text())
    await assert.rejects(responses[3]!.text())
  },
)

test(
  'a shared local SSE response forwards only event negotiation and stops on consumer cancellation',
  { timeout: 6000 },
  async (t) => {
    browser(t)
    let observed: Record<string, unknown> = {}
    const stopped = Promise.withResolvers<void>()
    let emit: (text: string) => void
    const port = await listen(t, (req, res) => {
      observed = req.headers
      res.on('close', stopped.resolve)
      res.setHeader('content-type', eventType)
      res.setHeader('set-cookie', 'blocked=1')
      res.flushHeaders()
      emit = (text) => res.write(text)
    })
    const helper = await startConnection({ ...shared, port })
    t.after(helper.close)
    const link = await pairService(helper.code)
    t.after(link.close)
    const headers = {
      cookie: 'blocked=1',
      authorization: 'Bearer synthetic',
      accept: eventType,
      'last-event-id': 'n-7',
    }
    const response = await link.fetch!(guest('/api/events', { headers }))
    assert.equal(observed.accept, eventType)
    assert.equal(observed['last-event-id'], 'n-7')
    assert.equal(observed.cookie, undefined)
    assert.equal(observed.authorization, undefined)
    assert.deepEqual([...response.headers], [['content-type', eventType]])
    const reader = response.body!.getReader()
    for (const event of ['data: 1\n\n', 'data: 2\n\n']) {
      emit!(event)
      assert.equal(fromBytes((await reader.read()).value), event)
    }
    await reader.cancel()
    await stopped.promise
  },
)

test(
  'the reverse grant bounds a stalled upload without closing other requests',
  { timeout: 6000 },
  async (t) => {
    browser(t)
    let hits = 0
    const port = await listen(t, (_, res) => {
      hits++
      res.end('ok')
    })
    const helper = await startConnection({ ...shared, port, allowWrites: true })
    t.after(helper.close)
    const link = await pairService(helper.code)
    t.after(link.close)
    const stopped = Promise.withResolvers<void>()
    const body = new ReadableStream({ cancel: () => stopped.resolve() })
    const upload = guest('/api/stream', {
      method: 'POST',
      body,
      duplex: 'half',
    } as RequestInit)
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const response = link.fetch!(upload)
    await new Promise((resolve) => setImmediate(resolve))
    t.mock.timers.tick(60001)
    t.mock.timers.reset()
    await assert.rejects(response)
    await stopped.promise
    assert.equal(hits, 0)
    assert.equal(await (await link.fetch!(guest('/ping'))).text(), 'ok')
  },
)

test(
  'late guest data racing a cancellation notice cannot tear down the whole pairing',
  { timeout: 6000 },
  async (t) => {
    browser(t)
    const helper = await startConnection(connected)
    t.after(helper.close)
    const actual = globalThis.fetch
    const release = Promise.withResolvers<void>()
    const queued = Promise.withResolvers<void>()
    const settled = Promise.withResolvers<number>()
    t.after(() => release.resolve())
    t.mock.method(
      globalThis,
      'fetch',
      async (url: string, init: RequestInit) => {
        const response = await actual(url, init)
        if (url.endsWith('/pair')) {
          // Delay control notices after the complete first line, so a response
          // chunk can arrive at the CLI after it has seen the frontend close.
          const decoder = new TextDecoder()
          let text = ''
          const delayed = response.body!.pipeThrough(
            new TransformStream<Uint8Array, Uint8Array>({
              async transform(bytes, controller) {
                text += decoder.decode(bytes, { stream: true })
                if (text.includes('"cancel":true')) {
                  queued.resolve()
                  await release.promise
                }
                controller.enqueue(bytes)
              },
            }),
          )
          return new Response(delayed)
        }
        if (url.endsWith('/error')) settled.resolve(response.status)
        return response
      },
    )
    let output: ReadableStreamDefaultController<Uint8Array>
    const link = await pairService(helper.code, {
      async serve(request) {
        if (request.url.endsWith('/ping')) return new Response('ok')
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              output = controller
            },
          }),
        )
      },
    })
    t.after(link.close)
    const get = (path: string) =>
      fetch('http://127.0.0.1:' + helper.port + path, {
        headers: { origin: clientOrigin, 'X-Potty-Key': helper.clientKey! },
      })
    const response = await get('/events')
    await response.body!.cancel()
    await queued.promise
    output!.enqueue(toBytes('late'))
    assert.equal(await settled.promise, 204)
    release.resolve()
    assert.equal(await (await get('/ping')).text(), 'ok')
  },
)

test(
  'reverse reader pulls one source chunk, splits it and aborts a stalled consumer',
  { timeout: 6000 },
  async (t) => {
    browser(t)
    const port = await listen(t, (_, res) => res.end('ordinary'))
    const helper = await startConnection({ ...shared, port })
    t.after(helper.close)
    const link = await pairService(helper.code)
    t.after(link.close)
    const actual = globalThis.fetch
    let pulls = 0
    let cancelled = 0
    t.mock.method(globalThis, 'fetch', (url: string, init: RequestInit) => {
      if (!url.endsWith('/local')) return actual(url, init)
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(c) {
            pulls++
            c.enqueue(new Uint8Array(2 * 65536 + 1))
          },
          cancel() {
            cancelled++
          },
        },
        { highWaterMark: 0 },
      )
      return Promise.resolve(
        new Response(stream, {
          headers: {
            'X-Potty-HTTP': encodeURIComponent(
              JSON.stringify({ status: 200, type: eventType }),
            ),
          },
        }),
      )
    })
    t.mock.timers.enable({ apis: ['setTimeout'] })
    try {
      const reader = (await link.fetch!(guest('/stream'))).body!.getReader()
      assert.equal(pulls, 0)
      for (const size of [65536, 65536, 1]) {
        t.mock.timers.tick(45000)
        assert.equal((await reader.read()).value?.length, size)
        assert.equal(pulls, 1)
      }
      t.mock.timers.tick(60001)
      await assert.rejects(reader.read(), /timed out/)
      assert.equal(cancelled, 1)
    } finally {
      t.mock.timers.reset()
    }
  },
)
