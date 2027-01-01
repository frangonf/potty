// An isolated HTTPS installation for the private review acceptance test.
// No DNS lookup, real identity provider, deployment or application process.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { hash, randomBytes, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream, readFileSync, readdirSync, statSync } from 'node:fs'
import {
  request,
  type Server,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import { createServer } from 'node:https'
import { pipeline } from 'node:stream'
import { extname, join } from 'node:path'
import { reviewServer } from '../services/reviews/server.ts'
import { publishReview } from '../services/reviews/store.ts'
import { reviewMetadata } from '../packaging/review.mjs'
import { buildReviewSite } from '../packaging/review-site.mjs'
import { demoReviews } from '../packaging/review-demo.mjs'

const origin = 'https://reviews.test'
const preview = 'https://{slot}.potty-apps.test'
const types: Record<string, string> = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.html': 'text/html; charset=utf-8',
  '.wasm': 'application/wasm',
}
const key = () => randomBytes(32).toString('hex')
async function listen(server: Server | ReturnType<typeof createServer>) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  return addr.port
}
function forward(
  req: IncomingMessage,
  res: ServerResponse,
  port: number,
  credential: string,
) {
  const headers = {
    ...req.headers,
    authorization: 'Bearer ' + credential,
    'x-potty-reviewer': 'reviewer-1',
  }
  delete headers.cookie
  const forward = request(
    {
      host: '127.0.0.1',
      port,
      path: req.url,
      headers,
      method: req.method,
      agent: false,
    },
    (response) => {
      res.writeHead(response.statusCode!, response.headers)
      pipeline(response, res, () => {})
    },
  )
  forward.on('error', () => res.destroy())
  res.once('close', () => forward.destroy())
  req.pipe(forward)
}

type Setup = {
  relay?: boolean
  published?: { id: string; metadata: Uint8Array; artifact: Uint8Array }
}
export async function provision(
  home: string,
  { relay = false, published }: Setup = {},
) {
  const site = join(home, 'site')
  const builds = join(home, 'builds')
  const directory = join(home, 'private')
  assert(!(published && relay))
  await buildReviewSite(site, { host: origin, preview, gateway: !published })
  const metadata =
    published &&
    reviewMetadata(JSON.parse(new TextDecoder().decode(published.metadata)))
  if (published) {
    assert.equal(hash('sha256', published.metadata), published.id)
    assert.equal(metadata!.visibility, 'private')
  }
  const repo = metadata?.repository ?? 'examples/field-notes'
  const bytes = published
    ? Buffer.from(published.artifact)
    : relay
      ? (await import('./review-netbird-relay-fixture.ts')).relayReview()
      : readFileSync(join(builds, (await demoReviews(builds)).review + '.bin'))
  const expiresAt = metadata?.expiresAt ?? Date.now() + 600000
  const { id: review } = publishReview(
    directory,
    bytes,
    {
      repository: repo,
      pr: metadata?.pr ?? 258,
      sha: metadata?.sha ?? hash('sha256', bytes).slice(0, 40),
      expiresAt,
      visibility: 'private',
    },
    published?.id,
  )
  const readKey = key(),
    proxyKey = key(),
    session = key()
  const headers = JSON.parse(readFileSync(join(site, 'headers.json'), 'utf8'))
  const files = new Map<string, string>()
  for (const area of ['host', 'preview']) {
    const base = join(site, area)
    for (const entry of readdirSync(base, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (entry.isDirectory()) continue
      assert.ok(entry.isFile())
      const file = join(entry.parentPath, entry.name)
      files.set(area + file.slice(base.length), file)
    }
  }
  assert.ok(!files.has('host/reviews/' + review + '.bin'))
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
      '/CN=reviews.test',
      '-addext',
      'subjectAltName=DNS:reviews.test,DNS:*.potty-apps.test',
      '-keyout',
      'host.key',
      '-out',
      'host.pem',
    ],
    {
      cwd: home,
      env: {
        HOME: home,
        TMPDIR: home,
        PATH: process.env.PATH,
        LANG: 'C.UTF-8',
      },
      stdio: 'ignore',
    },
  )
  const cert = readFileSync(join(home, 'host.pem'))
  const pin = hash(
    'sha256',
    new X509Certificate(cert).publicKey.export({ format: 'der', type: 'spki' }),
    'base64',
  )
  const store = reviewServer({
    directory,
    origin,
    repository: repo,
    readKey,
    publishKey: key(),
  })
  let feed = 0,
    api = 0
  const leaks: string[] = []
  const server = createServer(
    { cert, key: readFileSync(join(home, 'host.key')) },
    (req, res) => {
      const preview = /^[a-f0-9-]{36}\.potty-apps\.test$/.test(
        req.headers.host ?? '',
      )
      if (!preview && req.headers.host !== 'reviews.test')
        return res.writeHead(404).end()
      if (preview && req.headers.cookie) leaks.push('host cookie on display')
      const area = preview ? 'preview' : 'host'
      const path = new URL(req.url!, origin).pathname
      if (
        !preview &&
        (path.startsWith('/reviews/') || path.startsWith('/review-gateway/'))
      ) {
        if (
          req.headers.cookie !== 'session=' + session ||
          req.headers['sec-fetch-site'] !== 'same-origin'
        )
          return res
            .writeHead(403, { 'Cache-Control': 'private, no-store' })
            .end()
        if (path.startsWith('/reviews/') && req.method === 'GET')
          return forward(req, res, feed, readKey)
        if (api && path.startsWith('/review-gateway/') && req.method === 'POST')
          return forward(req, res, api, proxyKey)
        return res.writeHead(403).end()
      }
      const file = files.get(
        area + (path.endsWith('/') ? path + 'index.html' : path),
      )
      if (!file || req.method !== 'GET' || path.endsWith('.br'))
        return res.writeHead(404).end()
      if (
        req.headers['service-worker'] === 'script' &&
        (!preview || path !== '/potty-sw.js')
      )
        return res.writeHead(403).end()
      const size = statSync(file).size
      const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '')
      const start = range ? Number(range[1]) : 0
      const end = range ? Number(range[2]) : size - 1
      if (req.headers.range && (!range || start > end || end >= size))
        return res.writeHead(416).end()
      res.writeHead(range ? 206 : 200, {
        ...headers[area],
        'content-type': types[extname(file)] ?? 'application/octet-stream',
        'content-length': end - start + 1,
        'cache-control': 'no-cache',
        ...(range
          ? { 'content-range': 'bytes ' + start + '-' + end + '/' + size }
          : {}),
      })
      pipeline(createReadStream(file, { start, end }), res, () => {})
    },
  )
  function close() {
    server.close()
    server.closeAllConnections()
    store.close()
    store.closeAllConnections()
  }
  return {
    origin,
    review,
    proxyKey,
    expiresAt,
    leaks,
    cookie: {
      url: origin,
      name: 'session',
      value: session,
      httpOnly: true,
      secure: true,
      sameSite: 'Strict' as const,
    },
    async start(upstream?: Server) {
      try {
        if (upstream) api = await listen(upstream)
        feed = await listen(store)
        const port = await listen(server)
        const target = '127.0.0.1:' + port
        return [
          '--no-proxy-server',
          '--ignore-certificate-errors-spki-list=' + pin,
          '--host-resolver-rules=MAP reviews.test ' +
            target +
            ', MAP *.potty-apps.test ' +
            target +
            ', MAP * ~NOTFOUND',
        ]
      } catch (e) {
        close()
        throw e
      }
    },
    close,
  }
}
