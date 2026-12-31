// Real Nginx, browser and guest. Only synthetic .test sites resolve, directly
// to this process's unprivileged 127.0.0.1 listener. No deployment or login.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { hash, randomUUID, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { request, type RequestOptions } from 'node:https'
import { createServer } from 'node:net'
import { brotliDecompressSync } from 'node:zlib'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { writeNotes } from '../examples/branch/build.mjs'
import { packReview } from '../packaging/review.mjs'
import { reviewNginx } from '../packaging/review-nginx.mjs'
import { buildReviewSite } from '../packaging/review-site.mjs'
import { installedPacks, observePacks } from './review-segments-nginx.ts'
import {
  initializeStatic,
  publishStagedReview,
  staticDirectory,
} from '../services/reviews/static.ts'
import { publishReview } from '../services/reviews/store.ts'

const host = 'reviews.test'
const display = randomUUID() + '.potty-apps.test'
const origin = 'https://' + host
const preview = 'https://{slot}.potty-apps.test'
const repository = 'examples/field-notes'
const root = '.potty-dev'
mkdirSync(root, { recursive: true })
const home = mkdtempSync(join(realpathSync(root), 'review-nginx-'))
const site = join(home, 'site')
const reviews = join(home, 'public/reviews')
const env = {
  PATH: process.env.PATH,
  HOME: home,
  TMPDIR: home,
  LANG: 'C.UTF-8',
}

async function provision() {
  await buildReviewSite(site, {
    host: origin,
    preview,
    layers: true,
    pack: true,
    segments: process.argv.includes('--segments'),
    optimize: process.argv.includes('--optimize'),
  })
  const build = await writeNotes(join(home, 'project'))
  const bytes = packReview(build)
  const directory = join(home, 'stage')
  const { id } = publishReview(directory, bytes, {
    repository,
    pr: 258,
    sha: hash('sha256', bytes).slice(0, 40),
    expiresAt: Date.now() + 600000,
    visibility: 'public',
  })
  mkdirSync(reviews, { recursive: true, mode: 0o755 })
  initializeStatic(reviews, repository)
  await publishStagedReview(
    { directory, repository, id },
    staticDirectory(reviews, repository, { publicLayers: true }),
  )
  return id
}

async function portForTest() {
  const probe = createServer()
  probe.listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const address = probe.address()
  assert.ok(address && typeof address !== 'string' && address.port > 1024)
  probe.close()
  await once(probe, 'close')
  return address.port
}

function tls() {
  const cert = join(home, 'example.pem')
  const key = join(home, 'example.key')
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
      key,
      '-out',
      cert,
    ],
    { cwd: home, env, stdio: 'ignore' },
  )
  return { cert, key }
}

type Query = Pick<RequestOptions, 'method' | 'headers'>
function reader(port: number, ca: Buffer) {
  return async (domain: string, path: string, options: Query = {}) => {
    const req = request({
      host: '127.0.0.1',
      port,
      path,
      ca,
      servername: domain,
      headers: { Host: domain, ...options.headers },
      method: options.method,
      signal: AbortSignal.timeout(6000),
      agent: false,
    })
    const response = once(req, 'response')
    req.end()
    const [res] = await response
    const chunks: Buffer[] = []
    let received = 0
    for await (const chunk of res) {
      received += chunk.length
      assert.ok(received < 1024 * 1024)
      chunks.push(chunk)
    }
    assert.equal(res.headers['set-cookie'], undefined)
    assert.equal(res.headers['access-control-allow-origin'], undefined)
    return {
      status: res.statusCode,
      headers: res.headers,
      data: Buffer.concat(chunks),
    }
  }
}

async function delivery(get: ReturnType<typeof reader>, id: string) {
  await assert.rejects(
    get('unassigned.potty-apps.test', '/__potty/'),
    /unrecognized name|handshake failure/i,
  )
  const policy = JSON.parse(readFileSync(join(site, 'headers.json'), 'utf8'))
  for (const [area, domain, path] of [
    ['host', host, '/'],
    ['preview', display, '/__potty/'],
  ] as const) {
    const page = await get(domain, path)
    assert.equal(page.status, 200)
    assert.match(page.headers['content-type'], /^text\/html/)
    for (const [name, value] of Object.entries(policy[area]))
      assert.equal(page.headers[name.toLowerCase()], value)
    // Another display can set a cookie for the whole display domain.
    const foreign = await get(domain, path, {
      headers: { Cookie: 'session=example' },
    })
    assert.equal(foreign.status, area === 'host' ? 403 : 200)
    if (area === 'preview') assert.deepEqual(foreign.data, page.data)
    assert.equal(foreign.headers['set-cookie'], undefined)
    assert.equal(
      (
        await get(domain, path, {
          headers: { Authorization: 'Bearer example' },
        })
      ).status,
      403,
    )
  }
  const route = '/reviews/' + id
  for (const extension of ['json', 'bin', 'layers']) {
    const file = route + '.' + extension
    const response = await get(host, file)
    assert.equal(response.status, 200)
    assert.equal(
      response.headers['content-type'],
      extension === 'json' ? 'application/json' : 'application/octet-stream',
    )
    assert.equal(response.headers['content-disposition'], 'attachment')
    assert.equal(response.headers['x-content-type-options'], 'nosniff')
    assert.equal(
      response.headers['cross-origin-resource-policy'],
      'same-origin',
    )
    assert.equal(response.headers['cache-control'], 'no-store')
    assert.match(
      response.headers['content-security-policy'],
      /default-src 'none'.*sandbox/,
    )
    assert.deepEqual(
      response.data,
      readFileSync(
        join(
          extension === 'layers' ? reviews : join(home, 'stage'),
          id + '.' + extension,
        ),
      ),
    )
    assert.equal((await get(host, file, { method: 'HEAD' })).status, 200)
    assert.equal((await get(host, file, { method: 'POST' })).status, 405)
    assert.equal(
      (await get(host, file, { headers: { Cookie: 'test=1' } })).status,
      403,
    )
    assert.equal(
      (await get(host, file, { headers: { Authorization: 'Bearer test' } }))
        .status,
      403,
    )
    assert.equal((await get(display, file)).status, 404)
  }
  const fake = 'a'.repeat(64) + '.bin'
  symlinkSync(id + '.bin', join(reviews, fake))
  for (const path of [
    '/reviews',
    '/reviews/',
    '/reviews/.potty-public-v1',
    '/reviews/' + fake,
    '/reviews/../main.js',
    '/reviews/%2e%2e/config.json',
    route + '.js',
    route + '.bin.bak',
    '/main.js.br',
    '/potty-sw.js',
    '/headers.json',
    '/example.key',
    '/review-gateway/',
  ])
    assert.equal((await get(host, path)).status, 404, path)
  assert.equal((await get(display, '/config.json')).status, 404)
  assert.equal(
    (await get(host, '/', { headers: { Host: display } })).status,
    421,
  )
  const registration = { headers: { 'Service-Worker': 'script' } }
  assert.equal((await get(host, '/main.js', registration)).status, 403)
  assert.equal(
    (await get(display, '/__potty/entry.js', registration)).status,
    403,
  )
  assert.equal((await get(display, '/potty-sw.js', registration)).status, 200)
  const { node } = JSON.parse(
    readFileSync(join(site, 'host/config.json'), 'utf8'),
  )
  const vary = 'Accept-Encoding'
  const packs = installedPacks(site)
  assert.ok(packs.length)
  for (const [path, type] of [
    ['/main.js', 'text/javascript'],
    ['/review.css', 'text/css'],
    ['/potty/ghostty.wasm', 'application/wasm'],
    ...packs.map((path) => [path, 'application/octet-stream'] as const),
  ] as const) {
    const bytes = readFileSync(join(site, 'host', path))
    const compressed = readFileSync(join(site, 'host', path + '.br'))
    assert.deepEqual(
      brotliDecompressSync(compressed, { maxOutputLength: bytes.length }),
      bytes,
    )
    for (const [accept, shouldCompress] of [
      ['br', true],
      ['gzip, Br, deflate', true],
      ['gzip, br;q=0.001', true],
      ['br ; q=1.00', true],
      ['x-br', false],
      ['br ; q=0.000', false],
      ['gzip, br;q=0', false],
      ['br; q=0.0, Br', false],
      ['br;q=0.1234', false],
      ['identity', false],
    ] as const) {
      const result = await get(host, path, {
        method: bytes.byteLength > 900000 ? 'HEAD' : 'GET',
        headers: { 'Accept-Encoding': accept },
      })
      assert.equal(result.status, 200)
      assert.equal(result.headers.vary, vary)
      assert.equal(result.headers['content-type'], type, path)
      assert.equal(
        result.headers['content-encoding'],
        shouldCompress ? 'br' : undefined,
        accept,
      )
      const actual = shouldCompress ? compressed : bytes
      assert.equal(Number(result.headers['content-length']), actual.byteLength)
      if (bytes.byteLength <= 900000) assert.deepEqual(result.data, actual)
      for (const [key, value] of Object.entries(policy.host))
        assert.equal(result.headers[key.toLowerCase()], value)
    }
    const partial = await get(host, path, {
      headers: { Range: 'bytes=10-30', 'Accept-Encoding': 'br' },
    })
    assert.equal(partial.status, 206)
    assert.equal(partial.headers['content-encoding'], undefined)
    assert.deepEqual(partial.data, bytes.subarray(10, 31))
    assert.equal((await get(host, path + '.br')).status, 404)
  }
  const range = await get(host, node.url, {
    headers: { Range: 'bytes=0-31', 'Accept-Encoding': 'br' },
  })
  assert.equal(range.headers['content-encoding'], undefined)
  assert.equal(range.status, 206)
  assert.equal(range.data.length, 32)
  assert.match(range.headers['content-range'], /^bytes 0-31\//)
}

async function browserTest(port: number, cert: Buffer, id: string) {
  const target = '127.0.0.1:' + port
  const pin = hash(
    'sha256',
    new X509Certificate(cert).publicKey.export({ format: 'der', type: 'spki' }),
    'base64',
  )
  const browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env,
    args: [
      '--no-proxy-server',
      '--ignore-certificate-errors-spki-list=' + pin,
      '--host-resolver-rules=MAP reviews.test ' +
        target +
        ', MAP *.potty-apps.test ' +
        target +
        ', MAP * ~NOTFOUND',
    ],
  })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(45000)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('request', (req) => {
      const url = new URL(req.url())
      if (
        ['http:', 'https:'].includes(url.protocol) &&
        url.origin !== origin &&
        !url.hostname.endsWith('.potty-apps.test')
      )
        errors.push(url.origin)
    })
    await page.goto(origin + '/?review=' + id)
    await page.getByText('Public artifact', { exact: true }).waitFor()
    const sizes = await page.evaluate(
      async () =>
        (await (await caches.open('potty-review-public-v1')).keys()).length,
    )
    assert.ok(sizes > 0)
    const packs = observePacks(page, site)
    const ranges: number[] = []
    page.on('response', (response) => {
      if (response.url().endsWith(id + '.bin')) ranges.push(response.status())
    })
    await page.reload()
    await page.getByText('Public artifact', { exact: true }).waitFor()
    assert.ok(ranges.length >= 1 && ranges.every((status) => status === 206))
    packs.before()
    await page.getByRole('button', { name: 'Start review' }).click()
    const display = page.getByTestId('primary').frameLocator('iframe')
    const view = display.frameLocator('iframe')
    await view.getByText('Call Ana').waitFor({ timeout: 135000 })
    packs.after()
    await view.getByLabel('Note').fill('Nginx integration')
    await view.getByRole('button', { name: 'Add' }).click()
    await view.getByText('Nginx integration', { exact: true }).waitFor()
    const address = await display
      .locator('body')
      .evaluate(() => location.origin)
    assert.match(address, /^https:\/\/[a-f0-9-]{36}\.potty-apps\.test$/)
    assert.equal(
      await display.locator('body').evaluate(() => {
        try {
          return top?.document.title
        } catch (error) {
          return error.name
        }
      }),
      'SecurityError',
    )
    assert.deepEqual(await page.context().cookies(), [])
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}

async function run() {
  assert.notEqual(
    process.getuid?.(),
    0,
    'Run the acceptance test as an unprivileged account',
  )
  const id = await provision()
  const certificate = tls()
  const port = await portForTest()
  const options = {
    site,
    reviews,
    host: certificate,
    preview: certificate,
    loopbackPort: port,
  }
  assert.throws(() => reviewNginx({ ...options, loopbackPort: 80 }))
  assert.throws(() =>
    reviewNginx({
      ...options,
      host: { ...certificate, key: certificate.key + '"; injected on;' },
    }),
  )
  const conf = reviewNginx(options)
  assert.doesNotMatch(conf, /listen (?!127\.0\.0\.1:)/)
  // The documented operator command emits the same include, apart from the
  // listener. Never bind its public address in this test.
  const generated = execFileSync(
    process.execPath,
    [
      'packaging/review-nginx.mjs',
      '--site',
      site,
      '--reviews',
      reviews,
      '--host-cert',
      certificate.cert,
      '--host-key',
      certificate.key,
      '--preview-cert',
      certificate.cert,
      '--preview-key',
      certificate.key,
    ],
    { env, encoding: 'utf8' },
  )
  assert.equal(
    conf,
    generated.replaceAll('listen 443 ', 'listen 127.0.0.1:' + port + ' '),
  )
  const unexpected = join(site, 'host/extra.pem')
  writeFileSync(unexpected, 'test only')
  assert.throws(() => reviewNginx(options))
  unlinkSync(unexpected)
  assert.throws(() =>
    reviewNginx({
      ...options,
      preview: { ...certificate, key: join(site, 'preview/custom.key') },
    }),
  )
  const headers = join(site, 'headers.json')
  const trusted = readFileSync(headers)
  writeFileSync(headers, '{}')
  assert.throws(() => reviewNginx(options))
  writeFileSync(headers, trusted)
  const config = join(home, 'nginx.conf')
  writeFileSync(
    config,
    `
daemon off;
master_process off;
pid nginx.pid;
error_log nginx-errors.log error;
events {}
http {
  access_log off;
  client_body_temp_path body;
  proxy_temp_path proxy;
  fastcgi_temp_path fastcgi;
  uwsgi_temp_path uwsgi;
  scgi_temp_path scgi;
  ${conf}
}
`,
  )
  const args = ['-p', home + '/', '-e', 'stderr', '-c', config]
  execFileSync('nginx', ['-t', ...args], { env, cwd: home })
  const server = spawn('nginx', args, {
    env,
    cwd: home,
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  const done = once(server, 'exit')
  try {
    const ca = readFileSync(certificate.cert)
    const get = reader(port, ca)
    for (let i = 0; ; i++) {
      try {
        await get(host, '/')
        break
      } catch (error) {
        if (error.code !== 'ECONNREFUSED' || i > 50 || server.exitCode !== null)
          throw error
        await delay(50)
      }
    }
    await delivery(get, id)
    console.log(
      'Nginx verified TLS, both policies, static files, anonymous reads, worker restrictions and byte ranges.',
    )
    await browserTest(port, ca, id)
    console.log(
      'The public review opened from Nginx in Chromium. A separate display origin rendered data from guest Node and SQLite.',
    )
  } finally {
    server.kill('SIGTERM')
    await done
  }
}
try {
  await run()
} finally {
  rmSync(home, { recursive: true, force: true })
}
