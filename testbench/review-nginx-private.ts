// Real Nginx auth_request + private store + gateway + disposable browser Linux.
// No external DNS, organization login, real credential or live API.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { hash, randomBytes, randomUUID, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type Server } from 'node:http'
import {
  createServer as createTLS,
  request,
  type Server as TLSServer,
} from 'node:https'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { buildReviewSite } from '../packaging/review-site.mjs'
import { observePacks } from './review-segments-nginx.ts'
import { privateReviewNginx } from '../packaging/review-nginx-private.mjs'
import { packReview } from '../packaging/review.mjs'
import { writeNotes } from '../examples/branch/build.mjs'
import { prepareReview, readPrivate } from '../services/reviews/store.ts'
import { reviewServer } from '../services/reviews/server.ts'
import { createReviewGateway } from '../services/review-gateway/server.ts'
import { outputDirectory } from './fixture.mjs'

const host = 'reviews.test'
const origin = 'https://' + host
const preview = 'https://{slot}.potty-apps.test'
const display = preview.replace('{slot}', randomUUID()).slice(8)
const repository = 'examples/field-notes'
const key = () => randomBytes(32).toString('hex')
const session = key(),
  readKey = key(),
  proxyKey = key(),
  publishKey = key()
const cookie = '__Host-review=' + session
const secrets = [session, readKey, proxyKey, publishKey]
function redacted(text: string) {
  assert(
    !secrets.some((value) => text.includes(value)),
    'Unexpected test credential',
  )
}
outputDirectory()
const home = mkdtempSync(
  join(realpathSync('.potty-dev'), 'review-nginx-private-'),
)
const env = {
  HOME: home,
  TMPDIR: home,
  PATH: process.env.PATH,
  LANG: 'C.UTF-8',
}
const site = join(home, 'site')
const directory = join(home, 'private')
const cert = { cert: join(home, 'tls.pem'), key: join(home, 'tls.key') }
const readInclude = join(home, 'read.inc')
const gatewayInclude = join(home, 'gateway.inc')
const services: (Server | TLSServer)[] = []
async function listen(server: Server | TLSServer) {
  services.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object' && addr.port > 1024)
  return addr.port
}
function credential(file: string, value: string) {
  writeFileSync(
    file,
    'proxy_set_header Authorization "Bearer ' + value + '";\n',
    { mode: 0o600 },
  )
}

function client(port: number, ca: Buffer) {
  return async (
    path: string,
    method = 'GET',
    headers: Record<string, string> = {},
    body?: Uint8Array,
    domain = host,
  ) => {
    const req = request({
      host: '127.0.0.1',
      port,
      servername: domain,
      ca,
      path,
      method,
      agent: false,
      headers: {
        host: domain,
        ...(body ? { 'content-length': body.length } : {}),
        ...headers,
      },
      signal: AbortSignal.timeout(6000),
    })
    const response = once(req, 'response')
    req.end(body)
    const [res] = await response
    const chunks: Buffer[] = []
    let count = 0
    for await (const part of res) {
      count += part.length
      assert(count <= 2 * 1024 * 1024)
      chunks.push(part)
    }
    const data = Buffer.concat(chunks)
    redacted(JSON.stringify(res.headers))
    redacted(data.toString('latin1'))
    for (const field of [
      'set-cookie',
      'access-control-allow-origin',
      'location',
      'x-potty-reviewer',
      'authorization',
    ])
      assert.equal(res.headers[field], undefined)
    return { status: res.statusCode, headers: res.headers, data }
  }
}

async function browserTest(
  port: number,
  issuerPort: number,
  ca: Buffer,
  id: string,
  withdraw: () => void,
) {
  const target = '127.0.0.1:' + port
  const issuer = origin + ':8443/session'
  const pin = hash(
    'sha256',
    new X509Certificate(ca).publicKey.export({ format: 'der', type: 'spki' }),
    'base64',
  )
  const browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env,
    args: [
      '--no-proxy-server',
      '--ignore-certificate-errors-spki-list=' + pin,
      '--host-resolver-rules=MAP reviews.test:8443 127.0.0.1:' +
        issuerPort +
        ', MAP reviews.test ' +
        target +
        ', MAP *.potty-apps.test ' +
        target +
        ', MAP * ~NOTFOUND',
    ],
  })
  try {
    const page = await browser.newPage()
    const packs = observePacks(page, site)
    page.setDefaultTimeout(45000)
    const errors: string[] = []
    page.on('pageerror', () => errors.push('browser error'))
    page.on('request', (req) => {
      const url = new URL(req.url())
      if (
        ['http:', 'https:'].includes(url.protocol) &&
        url.origin !== origin &&
        url.origin !== new URL(issuer).origin &&
        !url.hostname.endsWith('.potty-apps.test')
      )
        errors.push('unexpected origin')
      if (secrets.some((value) => req.url().includes(value)))
        errors.push('secret in URL')
    })
    const url = origin + '/?review=' + id
    assert.equal((await page.goto(url))?.status(), 403)
    assert.equal((await page.goto(issuer))?.status(), 200)
    assert.equal((await page.goto(url))?.status(), 200)
    await page.getByText('Private artifact', { exact: true }).waitFor()
    assert.equal(await page.evaluate(() => document.cookie), '')
    const click = (name: string) =>
      page.getByRole('button', { name, exact: true }).click()
    packs.before()
    await click('Start review')
    const display = page.getByTestId('primary').frameLocator('iframe')
    const view = display.frameLocator('iframe')
    await view.getByText('Call Ana').waitFor({ timeout: 135000 })
    packs.after()
    const address = await display
      .locator('body')
      .evaluate(() => location.origin)
    assert.match(address, /^https:\/\/[a-f0-9-]{36}\.potty-apps\.test$/)
    assert.deepEqual(await page.context().cookies(address), [])
    await click('Connect')
    await click('Approved services')
    await page.getByLabel('Approved service').selectOption('staging-notes')
    await click('Allow service')
    await view.getByText('Synthetic gateway response').waitFor()
    await click('Connect')
    await page.getByRole('button', { name: /^Revoke Primary / }).click()
    await click('Close')
    await view.getByText('Call Ana').waitFor()
    withdraw()
    const denied = await page.evaluate(async (ref) => {
      const statuses = []
      for (const path of [
        '/reviews/' + ref + '.json',
        '/reviews/' + ref + '.bin',
        '/review-gateway/list',
      ]) {
        const response = await fetch(
          path,
          path.startsWith('/review-gateway')
            ? { method: 'POST', headers: { 'X-Potty-Review': ref } }
            : {},
        )
        statuses.push(response.status)
      }
      return statuses
    }, id)
    assert.deepEqual(denied, [403, 403, 403])
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}

async function exercise() {
  assert.notEqual(process.getuid?.(), 0)
  await buildReviewSite(site, {
    host: origin,
    preview,
    gateway: true,
    segments: process.argv.includes('--segments'),
  })
  const bytes = packReview(await writeNotes(join(home, 'application')))
  const revision = {
    repository,
    pr: 258,
    sha: hash('sha256', bytes).slice(0, 40),
    expiresAt: Date.now() + 600000,
    visibility: 'private' as const,
  }
  const { id, metadata } = prepareReview(bytes, revision)
  const route = '/reviews/' + id
  const reads = { Cookie: cookie, 'Sec-Fetch-Site': 'same-origin' }
  const gatewayHeaders = { ...reads, Origin: origin, 'X-Potty-Review': id }
  const publishHeaders = {
    Authorization: 'Bearer ' + publishKey,
    'X-Potty-PR': String(revision.pr),
    'X-Potty-SHA': revision.sha,
    'X-Potty-Expires': String(revision.expiresAt),
    'Content-Type': 'application/octet-stream',
  }
  const control = { user: 'reviewer-1', active: true, redirect: false }
  let checks = 0,
    providers = 0
  const issues: string[] = []
  const auth = createServer((req, res) => {
    checks++
    if (
      req.url !== '/check' ||
      req.method !== 'GET' ||
      req.headers['x-potty-repository'] !== repository ||
      req.headers.authorization ||
      req.headers['x-potty-reviewer'] ||
      req.headers['x-potty-grant'] ||
      req.headers['x-potty-review'] ||
      req.headers['x-potty-path']
    )
      issues.push('untrusted authentication inputs')
    if (control.redirect)
      return res.writeHead(302, { Location: 'https://login.invalid' }).end()
    if (!control.active || req.headers.cookie !== cookie)
      return res.writeHead(403).end()
    res
      .writeHead(204, {
        'X-Potty-Reviewer': control.user,
        'Set-Cookie': 'should-not-leak=1',
      })
      .end()
  })
  let expired = false
  const store = reviewServer(
    {
      directory,
      origin,
      repository,
      readKey,
      publishKey,
    },
    () => (expired ? revision.expiresAt : Date.now()),
  )
  const policy = JSON.parse(
    readFileSync('examples/review-gateway/policy.json', 'utf8'),
  )
  policy.origin = origin
  Object.assign(policy.services[0], {
    service: 'app',
    review: id,
    target: {
      kind: 'https',
      hostname: 'api.example.org',
      port: 443,
      address: '93.184.216.34',
    },
  })
  const gateway = createReviewGateway({
    policy,
    proxyKey,
    expires(review) {
      return JSON.parse(
        readPrivate(
          directory,
          repository,
          review,
          'json',
          Date.now(),
        ).toString(),
      ).expiresAt
    },
    async https(_target, request) {
      assert.equal(request.method, 'GET')
      assert.equal(request.url, 'http://localhost/api/notes')
      assert.deepEqual([...request.headers], [])
      providers++
      return Response.json({
        server: 'Synthetic',
        notes: [{ id: 1, text: 'Synthetic gateway response' }],
      })
    },
  })
  for (const service of [store, gateway.server])
    service.prependListener('request', (req) => {
      if (
        req.headers.cookie ||
        req.headers['x-forwarded-for'] ||
        req.headers['x-test-secret']
      )
        issues.push('untrusted upstream header')
      if (service === gateway.server) {
        if (
          req.headers.authorization !== 'Bearer ' + proxyKey ||
          (req.headers['x-potty-reviewer'] ?? '') !== control.user
        )
          issues.push('wrong gateway identity')
      } else if (req.method === 'GET') {
        if (
          req.headers.authorization !== 'Bearer ' + readKey ||
          req.headers['x-potty-reviewer']
        )
          issues.push('wrong read credentials')
      }
    })
  const authPort = await listen(auth)
  const servicePort = await listen(store)
  const gatewayPort = await listen(gateway.server)
  const probe = createServer()
  const loopbackPort = await listen(probe)
  probe.close()
  await once(probe, 'close')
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
      cert.key,
      '-out',
      cert.cert,
    ],
    { cwd: home, env, stdio: 'ignore' },
  )
  credential(readInclude, readKey)
  credential(gatewayInclude, proxyKey)
  const config = {
    site,
    host: cert,
    preview: cert,
    repository,
    authPort,
    servicePort,
    readInclude,
    gateway: { port: gatewayPort, include: gatewayInclude },
    loopbackPort,
  }
  const conf = privateReviewNginx(config)
  redacted(conf)
  // Both deployments use the same host and display policy. The installed
  // workspace must agree with the proxy about gateway availability.
  const installed = join(site, 'host/config.json')
  const settings = readFileSync(installed, 'utf8')
  const privateOnly = { ...config, gateway: undefined }
  const withoutGateway = { ...JSON.parse(settings), gateway: false }
  writeFileSync(installed, JSON.stringify(withoutGateway))
  const basic = privateReviewNginx(privateOnly)
  assert.doesNotMatch(basic, /review-gateway|X-Potty-Reviewer \$/)
  assert.throws(() => privateReviewNginx(config))
  writeFileSync(
    installed,
    JSON.stringify({ ...withoutGateway, publicLayers: true }),
  )
  assert.throws(() => privateReviewNginx(privateOnly))
  writeFileSync(installed, settings)
  assert.doesNotMatch(conf, /listen (?!127\.0\.0\.1:)/)
  const rendered = execFileSync(
    process.execPath,
    [
      'packaging/review-nginx-private.mjs',
      '--site',
      site,
      '--host-cert',
      cert.cert,
      '--host-key',
      cert.key,
      '--preview-cert',
      cert.cert,
      '--preview-key',
      cert.key,
      '--repository',
      repository,
      '--auth-port',
      String(authPort),
      '--service-port',
      String(servicePort),
      '--read-include',
      readInclude,
      '--gateway-port',
      String(gatewayPort),
      '--gateway-include',
      gatewayInclude,
    ],
    { env, encoding: 'utf8' },
  )
  redacted(rendered)
  assert.equal(
    conf,
    rendered.replaceAll(
      'listen 443 ',
      'listen 127.0.0.1:' + loopbackPort + ' ',
    ),
  )
  const bad = join(home, 'bad.inc')
  writeFileSync(bad, 'return 200;\n', { mode: 0o600 })
  const linked = join(home, 'linked.inc')
  symlinkSync(readInclude, linked)
  for (const patch of [
    { repository: 'a/b;' },
    { authPort: 80 },
    { authPort: servicePort },
    { servicePort: loopbackPort },
    { readInclude: gatewayInclude },
    { readInclude: bad },
    { readInclude: linked },
    { readInclude: join(site, 'host/config.json') },
    { gateway: undefined },
  ])
    assert.throws(() => privateReviewNginx({ ...config, ...patch }))
  chmodSync(readInclude, 0o644)
  assert.throws(() => privateReviewNginx(config))
  chmodSync(readInclude, 0o600)
  const writable = join(home, 'unsafe')
  mkdirSync(writable)
  chmodSync(writable, 0o777)
  const unsafe = join(writable, 'read.inc')
  credential(unsafe, readKey)
  assert.throws(() => privateReviewNginx({ ...config, readInclude: unsafe }))
  const nginx = join(home, 'nginx.conf')
  writeFileSync(
    nginx,
    `
daemon off;
master_process off;
pid nginx.pid;
events {}
error_log nginx-errors.log error;
http {
  access_log access.log;
  client_body_temp_path body;
  proxy_temp_path proxy;
  fastcgi_temp_path fastcgi;
  uwsgi_temp_path uwsgi;
  scgi_temp_path scgi;
  ${conf}
}
`,
  )
  const args = ['-p', home + '/', '-e', 'stderr', '-c', nginx]
  execFileSync('nginx', ['-t', ...args], { env, cwd: home })
  const child = spawn('nginx', args, {
    env,
    cwd: home,
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  const finished = once(child, 'exit')
  try {
    const ca = readFileSync(cert.cert)
    // Stand in for a trusted sign-in service on the exact same host.
    // Only this disposable TLS listener can issue the synthetic session.
    const issuerPort = await listen(
      createTLS({ cert: ca, key: readFileSync(cert.key) }, (req, res) => {
        if (req.url !== '/session' || req.headers.host !== host + ':8443')
          return res.writeHead(404).end()
        res
          .writeHead(200, {
            'content-type': 'text/plain',
            'cache-control': 'no-store',
            'set-cookie': cookie + '; Path=/; Secure; HttpOnly; SameSite=Lax',
          })
          .end('Signed in for synthetic test')
      }),
    )
    const get = client(loopbackPort, ca)
    for (let i = 0; ; i++) {
      try {
        await get('/config.json')
        break
      } catch (error) {
        if (error.code !== 'ECONNREFUSED' || i > 50 || child.exitCode !== null)
          throw error
        await delay(50)
      }
    }
    const configJSON = await get('/config.json')
    assert.equal(configJSON.status, 200)
    const disk = JSON.parse(configJSON.data.toString()).node.url
    assert.equal((await get(disk, 'GET', { Range: 'bytes=0-63' })).status, 206)
    assert.equal(checks, 0)
    for (const path of [
      '/',
      '/index.html',
      '/?review=' + id,
      route + '.json',
      route + '.bin',
    ]) {
      assert.equal((await get(path)).status, 403, path)
      assert.equal(
        (await get(path, 'GET', { ...reads, Cookie: 'wrong=1' })).status,
        403,
      )
    }
    const landing = await get('/?review=' + id, 'GET', reads)
    assert.equal(landing.status, 200)
    assert.equal(landing.headers['cache-control'], 'private, no-store')
    control.redirect = true
    for (const denial of [
      await get('/', 'GET', reads),
      await get(route + '.json', 'GET', reads),
      await get('/review-gateway/list', 'POST', gatewayHeaders),
    ])
      assert(denial.status >= 400)
    control.redirect = false
    const before = checks
    assert.equal(
      (
        await get(
          route,
          'PUT',
          { ...publishHeaders, Authorization: 'Bearer ' + readKey },
          bytes,
        )
      ).status,
      403,
    )
    assert.equal(
      (await get(route, 'PUT', { ...publishHeaders, Cookie: cookie }, bytes))
        .status,
      403,
    )
    assert.equal((await get(route, 'DELETE')).status, 403)
    assert.equal(
      (await get(route, 'PUT', { ...publishHeaders, Origin: origin }, bytes))
        .status,
      403,
    )
    assert.equal((await get(route, 'PUT', publishHeaders, bytes)).status, 201)
    assert.equal(checks, before)
    const meta = await get(route + '.json', 'GET', {
      ...reads,
      'X-Test-Secret': 'rejected',
      'X-Potty-Reviewer': 'admin',
    })
    assert.equal(meta.status, 200)
    assert.deepEqual(JSON.parse(meta.data.toString()), metadata)
    assert.equal(meta.headers['cache-control'], 'private, no-store')
    assert.equal(meta.headers['content-disposition'], 'attachment')
    assert.equal(meta.headers['x-content-type-options'], 'nosniff')
    assert.equal(meta.headers['cross-origin-resource-policy'], 'same-origin')
    assert((await get(route + '.bin', 'GET', reads)).data.equals(bytes))
    for (const path of [
      route + '.layers',
      route + '.bin?query=1',
      route + '.js',
      route + '/../main.js',
      '/_potty_auth',
      '/reviews/',
      '/read.inc',
    ])
      assert.equal((await get(path, 'GET', reads)).status, 404, path)
    assert.equal(
      (await get(route + '.bin', 'GET', reads, undefined, display)).status,
      404,
    )
    assert.equal(
      (await get(route + '.bin', 'GET', {}, undefined, display)).status,
      404,
    )
    assert.equal(
      (
        await get(
          '/potty-sw.js',
          'GET',
          { Authorization: 'Bearer x' },
          undefined,
          display,
        )
      ).status,
      403,
    )
    for (const headers of [{}, { Cookie: 'shared=1' }] as Record<
      string,
      string
    >[])
      assert.equal(
        (await get('/potty-sw.js', 'GET', headers, undefined, display)).status,
        200,
      )
    assert.equal(
      (await get(route + '.json', 'GET', { ...reads, host: display })).status,
      421,
    )
    assert.equal(
      (
        await get(route + '.json', 'GET', {
          ...reads,
          Authorization: 'Bearer ' + readKey,
        })
      ).status,
      403,
    )
    for (const patch of [
      { 'Sec-Fetch-Site': 'cross-site' },
      { Origin: 'https://outside.invalid' },
      { Cookie: '' },
      { Authorization: 'Bearer ' + proxyKey },
    ] as Record<string, string>[]) {
      assert.equal(
        (await get(route + '.bin', 'GET', { ...reads, ...patch })).status,
        403,
      )
      assert.equal(
        (
          await get('/review-gateway/list', 'POST', {
            ...gatewayHeaders,
            ...patch,
          })
        ).status,
        403,
      )
    }
    assert.equal(
      (await get('/review-gateway/list', 'GET', gatewayHeaders)).status,
      405,
    )
    assert.equal(
      (await get('/review-gateway/list?q', 'POST', gatewayHeaders)).status,
      404,
    )
    control.user = ''
    assert.equal(
      (
        await get('/review-gateway/list', 'POST', {
          ...gatewayHeaders,
          'X-Potty-Reviewer': 'reviewer-1',
        })
      ).status,
      403,
    )
    control.user = 'not-listed'
    const denied = await get('/review-gateway/list', 'POST', {
      ...gatewayHeaders,
      'X-Potty-Reviewer': 'reviewer-1',
    })
    assert.equal(denied.status, 200)
    assert.deepEqual(JSON.parse(denied.data.toString()), [])
    control.user = 'reviewer-1'
    await browserTest(loopbackPort, issuerPort, ca, id, () => {
      control.active = false
    })
    assert.equal(providers, 1)
    assert.equal(gateway.stats().grants, 0)
    control.active = true
    expired = true
    assert.equal((await get(route + '.bin', 'GET', reads)).status, 404)
    control.active = false
    assert.equal(
      (
        await get(route, 'DELETE', {
          Authorization: publishHeaders.Authorization,
          'X-Potty-PR': String(revision.pr),
        })
      ).status,
      204,
    )
    control.active = true
    expired = false
    assert.equal((await get(route + '.json', 'GET', reads)).status, 404)
    assert.deepEqual(issues, [])
    console.log(
      'Verified private publishing, authenticated SQLite review and monitored gateway through TLS Nginx, revocation and cleanup',
    )
  } finally {
    child.kill('SIGTERM')
    await finished
    gateway.close()
    for (const file of ['access.log', 'nginx-errors.log'])
      assert.equal(readFileSync(join(home, file)).length, 0)
  }
}
try {
  await exercise()
} finally {
  for (const service of services) {
    service.close()
    service.closeAllConnections()
  }
  rmSync(home, { recursive: true, force: true })
}
