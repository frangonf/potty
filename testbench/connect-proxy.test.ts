import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request, type RequestListener } from 'node:http'
import { test, type TestContext } from 'node:test'
import {
  createDevProxy,
  viteReviewProxy,
  type DevProxyOptions,
} from '../packages/network/src/connect-proxy.ts'

const key = 't'.repeat(43)
const origin = 'http://127.0.0.1:5173'
const options = { origin, key, port: 8000 }
const notes = { method: 'GET', path: '/api/notes' } as const
const meta = {
  'sec-fetch-site': 'same-origin',
  'sec-fetch-mode': 'cors',
  'sec-fetch-dest': 'empty',
}
async function site(t: TestContext, run: RequestListener) {
  const server = createServer(run)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return { server, port: address.port }
}

test('only explicit uppercase methods and canonical exact /api paths can omit the marker', () => {
  const make = (method: string, path: string) =>
    viteReviewProxy({
      ...options,
      sameOriginRoutes: [
        { method, path },
      ] as DevProxyOptions['sameOriginRoutes'],
    })
  for (const path of [
    '/admin',
    '/api',
    '/api/',
    '/api/x/',
    '/api/x/y/..',
    '/api/./x',
    '/api//x',
    '/api/*',
    '/api/x?',
    '/api/x?page=1',
    '/api/x#test',
    '/api/%2e%2e/x',
    '/api/a%2Fb',
    '/api/\\x',
    '/api/' + 'a'.repeat(2048),
  ])
    assert.throws(() => make('GET', path))
  for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'])
    make(method, notes.path)
  for (const method of ['get', '*', 'OPTIONS', 'CONNECT', 'TRACE', 'POST '])
    assert.throws(() => make(method, notes.path))
  assert.throws(() =>
    viteReviewProxy({ ...options, sameOriginRoutes: Array(33).fill(notes) }),
  )
  assert.throws(() =>
    viteReviewProxy({ ...options, sameOriginRoutes: [notes, notes] }),
  )
})

test('the Vite plugin refuses exposed settings, conflicting proxies and key interpolation before mounting', () => {
  for (const value of [
    'http://0.0.0.0:5173',
    'https://127.0.0.1:5173',
    'http://localhost:5173',
    'http://127.0.0.1',
    'http://127.0.0.1:8000',
  ])
    assert.throws(() => viteReviewProxy({ ...options, origin: value }))
  const plugin = viteReviewProxy({ ...options, sameOriginRoutes: [notes] })
  assert.equal(plugin.apply, 'serve')
  assert.equal(plugin.enforce, 'pre')
  const config = plugin.config()
  assert.deepEqual(config.server, {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    cors: false,
  })
  assert.ok(!JSON.stringify([plugin, config]).includes(key))
  const server = {
    httpServer: { address: () => null },
    middlewares: {
      use() {
        throw Error('mounted before validation')
      },
    },
  }
  for (const overrides of [
    { cors: true },
    { cors: { origin: '*' } },
    { host: '0.0.0.0' },
    { strictPort: false },
    { port: 5174 },
    { https: {} },
    { proxy: { '/api': 'http://127.0.0.1:8080' } },
    { middlewareMode: true },
    { headers: { 'Access-Control-Allow-Origin': '*' } },
    { allowedHosts: true },
    { origin: 'http://outside.invalid' },
  ])
    assert.throws(
      () =>
        plugin.configureServer({
          ...server,
          config: { server: { ...config.server, ...overrides } },
        }),
      /Vite/,
    )
  for (const change of [
    { env: { VITE_POTTY_KEY: key } },
    { define: { 'process.env': { POTTY_KEY: key } } },
  ]) {
    assert.throws(
      () =>
        plugin.configureServer({ ...server, config: { ...config, ...change } }),
      (error) =>
        error instanceof Error &&
        /Vite/.test(error.message) &&
        !error.message.includes(key),
    )
  }
})

test(
  'unmarked access is limited to exact routes, genuine fetch metadata and explicit write origins',
  { timeout: 10000 },
  async (t) => {
    const hits: string[] = []
    const helper = await site(t, (req, res) => {
      hits.push(req.method + ' ' + req.url)
      assert.equal(req.headers.origin, frontend)
      assert.equal(req.headers['x-potty-key'], key)
      for (const name of [
        'cookie',
        'authorization',
        'x-potty-proxy',
        'x-other',
        'sec-fetch-site',
      ])
        assert.equal(req.headers[name], undefined)
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': 'blocked=1',
        'x-potty-key': key,
      })
      req.resume()
      res.end('{"ok":1}')
    })
    let middleware: ReturnType<typeof createDevProxy>
    const client = await site(t, (req, res) =>
      middleware(req, res, () => res.end('normal page')),
    )
    const frontend = 'http://127.0.0.1:' + client.port
    const routes = [
      { method: 'GET' as const, path: '/api/notes' },
      { method: 'POST' as const, path: '/api/notes' },
    ]
    const plugin = viteReviewProxy({
      origin: frontend,
      port: helper.port,
      key,
      sameOriginRoutes: routes,
    })
    routes[0]!.path = '/api/modified'
    let address = client.server.address()
    plugin.configureServer({
      config: plugin.config(),
      httpServer: { address: () => address },
      middlewares: {
        use(handler) {
          middleware = handler
        },
      },
    })
    async function send(
      headers: Record<string, string | undefined>,
      method = 'GET',
      path: string = notes.path,
    ) {
      const req = request(frontend, {
        headers: Object.fromEntries(
          Object.entries(headers).filter(([, v]) => v !== undefined),
        ),
        method,
        path,
        agent: false,
      })
      const response = once(req, 'response')
      req.end(method === 'POST' ? '{}' : undefined)
      const [answer] = await response
      answer.resume()
      assert.equal(answer.headers['access-control-allow-origin'], undefined)
      assert.equal(answer.headers['set-cookie'], undefined)
      assert.equal(answer.headers['x-potty-key'], undefined)
      return answer.statusCode
    }
    for (const override of [
      { origin: 'null' },
      { origin: 'http://localhost:' + client.port },
      { host: 'localhost:' + client.port },
      { 'sec-fetch-site': 'cross-site', origin: frontend },
      { 'sec-fetch-site': 'same-site' },
      { 'sec-fetch-site': undefined },
      { 'sec-fetch-mode': 'no-cors' },
      { 'sec-fetch-mode': 'navigate' },
      { 'sec-fetch-mode': undefined },
      { 'sec-fetch-dest': 'document' },
      { 'sec-fetch-dest': 'script' },
      { 'sec-fetch-dest': undefined },
      { 'x-potty-proxy': 'unexpected' },
      { accept: 'text/event-stream' },
    ])
      assert.equal(await send({ ...meta, ...override }), 403)
    assert.equal(await send(meta, 'POST'), 403)
    assert.equal(
      await send(
        { ...meta, origin: 'http://localhost:' + client.port },
        'POST',
      ),
      403,
    )
    for (const method of ['PATCH', 'PUT', 'DELETE', 'HEAD', 'OPTIONS'])
      assert.equal(await send({ ...meta, origin: frontend }, method), 403)
    for (const path of [
      '/api/modified',
      '/api/notes/',
      '/api/notes?',
      '/api/notes?secret=x',
      '/api/%6eotes',
      '/api/notes/x',
      '/api/x/../notes',
      '/api//notes',
    ])
      assert.equal(await send(meta, 'GET', path), 403)
    address = null
    assert.equal(await send(meta), 403)
    address = { address: '0.0.0.0', port: client.port, family: 'IPv4' }
    assert.equal(await send(meta), 403)
    address = client.server.address()
    assert.deepEqual(hits, [])
    assert.equal(
      await send({
        ...meta,
        cookie: 'blocked=1',
        authorization: 'Bearer test',
        'x-other': 'test',
      }),
      200,
    )
    assert.equal(await send({ ...meta, 'sec-fetch-mode': 'same-origin' }), 200)
    assert.equal(await send({ ...meta, origin: frontend }, 'POST'), 200)
    assert.equal(
      await send({ ...meta, 'x-potty-proxy': '1' }, 'GET', '/api/other?q=3'),
      200,
    )
    assert.deepEqual(hits, [
      'GET /api/notes',
      'GET /api/notes',
      'POST /api/notes',
      'GET /api/other?q=3',
    ])
    middleware = createDevProxy({ origin: frontend, port: helper.port, key })
    assert.equal(await send(meta), 403)
  },
)
