// Temporary TLS origin, synthetic login proxy and fake downstream.
// The browser never sees the proxy proof or the real service destination.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSync } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { createReviewGateway } from '../services/review-gateway/server.ts'

const root = mkdtempSync(join(tmpdir(), 'potty-review-gateway-'))
const env = {
  HOME: root,
  TMPDIR: root,
  PATH: process.env.PATH,
  LANG: 'C.UTF-8',
}
const proxyKey = randomBytes(32).toString('hex')
const review = randomBytes(32).toString('hex')
let browser: Browser | undefined,
  server: ReturnType<typeof createServer> | undefined
let gateway: ReturnType<typeof createReviewGateway> | undefined
try {
  execFileSync(
    'openssl',
    [
      'req',
      '-new',
      '-newkey',
      'rsa:2048',
      '-x509',
      '-days',
      '1',
      '-nodes',
      '-subj',
      '/CN=localhost',
      '-keyout',
      'temp.key',
      '-out',
      'temp.pem',
    ],
    { cwd: root, env, stdio: 'ignore' },
  )
  const code = buildSync({
    entryPoints: ['packages/network/src/review-gateway.ts'],
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  }).outputFiles[0]!.text
  let port: number
  const requests: string[] = []
  server = createServer(
    {
      key: readFileSync(join(root, 'temp.key')),
      cert: readFileSync(join(root, 'temp.pem')),
    },
    (req, res) => {
      if (req.url === '/sdk.js')
        return res
          .writeHead(200, { 'content-type': 'text/javascript' })
          .end(code)
      if (req.method === 'GET')
        return res
          .writeHead(200, {
            'Content-Type': 'text/html',
            'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy':
              "default-src 'none'; script-src 'self'; connect-src 'self'",
            'set-cookie':
              'session=synthetic; Secure; HttpOnly; SameSite=Strict',
          })
          .end('<title>Trusted host</title>')
      if (
        !req.url?.startsWith('/review-gateway/') ||
        req.headers.cookie !== 'session=synthetic'
      )
        return res.writeHead(403).end()
      requests.push(req.url)
      const { cookie, ...headers } = req.headers
      const proxy = request(
        {
          host: '127.0.0.1',
          port,
          path: req.url,
          method: req.method,
          headers: {
            ...headers,
            authorization: 'Bearer ' + proxyKey,
            'x-potty-reviewer': 'reviewer-1',
          },
        },
        (response) => {
          res.writeHead(response.statusCode!, response.headers)
          response.pipe(res)
        },
      )
      proxy.on('error', () => res.destroy())
      req.pipe(proxy)
    },
  )
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const origin = 'https://127.0.0.1:' + address.port
  const policy = JSON.parse(
    readFileSync('examples/review-gateway/policy.json', 'utf8'),
  )
  policy.origin = origin
  Object.assign(policy.services[0], {
    review,
    allowWrites: true,
    target: {
      kind: 'https',
      address: '93.184.216.34',
      hostname: 'api.example.org',
      port: 443,
    },
  })
  const expiry = Date.now() + 60_000
  gateway = createReviewGateway({
    policy,
    proxyKey,
    expires: (id) => (id === review ? expiry : 0),
    async https(_, input) {
      assert.deepEqual([...input.headers.keys()], ['content-type'])
      assert.equal(input.url, 'http://localhost/api/notes')
      return new Response(await input.arrayBuffer(), {
        status: 201,
        headers: { 'set-cookie': 'hidden', 'content-type': 'text/plain' },
      })
    },
  })
  gateway.server.listen(0, '127.0.0.1')
  await once(gateway.server, 'listening')
  const upstream = gateway.server.address()
  assert.ok(upstream && typeof upstream !== 'string')
  port = upstream.port
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env,
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  })
  const page = await browser.newPage({ ignoreHTTPSErrors: true })
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  )
  await page.goto(origin)
  const result = await page.evaluate(async (review) => {
    const path = '/sdk.js'
    const sdk: typeof import('../packages/network/src/review-gateway.ts') =
      await import(path)
    const offers = await sdk.listGatewayServices(review)
    const link = await sdk.openGatewayService(review, offers[0]!, {
      allowWrites: true,
    })
    const response = await link.fetch(
      new Request('http://localhost/api/notes', {
        method: 'POST',
        body: 'synthetic data',
        headers: { authorization: 'must not cross' },
      }),
    )
    const text = await response.text()
    await link.close()
    return {
      text,
      status: response.status,
      headers: [...response.headers.keys()],
      closed: link.signal.aborted,
    }
  }, review)
  assert.deepEqual(result, {
    text: 'synthetic data',
    status: 201,
    headers: ['content-type'],
    closed: true,
  })
  assert.deepEqual(
    requests,
    ['list', 'open', 'call', 'close'].map(
      (operation) => '/review-gateway/' + operation,
    ),
  )
  assert.equal(gateway.stats().grants, 0)
  console.log(
    'Verified isolated HTTPS browser gateway authorization, delivery and revocation',
  )
} finally {
  await browser?.close()
  server?.close()
  server?.closeAllConnections()
  gateway?.close()
  gateway?.server.closeAllConnections()
  rmSync(root, { recursive: true, force: true })
}
