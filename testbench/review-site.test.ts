import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { sitePolicy, resolveSite } from '../packaging/review-policy.mjs'
import { serveReview } from '../packaging/review-server.mjs'

const origin = 'https://reviews.example.org'
const preview = 'https://{slot}.apps.example.net'
const config = { origin, preview }
test('deployment isolates the display and reserves loopback and relays for opt-in hosts', () => {
  const plan = resolveSite(config)
  const headers = sitePolicy(plan)
  const host = headers.host['Content-Security-Policy']
  assert.match(host, /frame-src https:\/\/\*\.apps\.example\.net/)
  assert.match(host, /connect-src 'self'(?:;|$)/)
  assert.ok(!host.includes('localhost') && !host.includes('127.0.0.1'))
  assert.match(
    headers.preview['Content-Security-Policy'],
    /frame-ancestors https:\/\/reviews.example.org/,
  )
  const extra = sitePolicy(
    resolveSite({ ...config, local: true, relay: 'https://relay.example.com' }),
  )
  assert.match(
    extra.host['Content-Security-Policy'],
    /wss:\/\/relay\.example\.com/,
  )
  assert.match(
    extra.host['Content-Security-Policy'],
    /http:\/\/127\.0\.0\.1:\*/,
  )
  assert.deepEqual(extra.preview, headers.preview)
})
test('installation rejects non-disposable, credential-bearing and same-site display settings', () => {
  for (const item of [
    { preview: 'https://a.example.net' },
    { preview: 'https://{slot}.reviews.example.org' },
    { preview: 'https://{slot}.apps.example.org' },
    { preview: 'https://{slot}.evil.net/?foo' },
    { preview: 'https://{slot}.apps.example.net:99;' },
    { preview: 'http://{slot}.evil.net' },
    { origin: 'https://auth@owner.example.com' },
    { origin: 'http://insecure.example.com' },
    { relay: 'https://relay.example.com/path' },
    { relay: 'https://relay.example.com/?auth=abc' },
  ])
    assert.throws(() => resolveSite({ ...config, ...item }))
})
test('standalone deployments never compile a demonstration project', async (t) => {
  const { buildReviewSite } = await import('../packaging/review-site.mjs')
  const root = mkdtempSync(join(tmpdir(), 'potty-demo-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const flag of ['next', 'services', 'django', 'peer']) {
    await assert.rejects(
      buildReviewSite(join(root, flag), {
        host: origin,
        preview,
        [flag]: true,
      }),
      /--demo/,
    )
  }
})
test('the loopback server rejects foreign hosts, write methods, invalid ranges, worker replacement and symlinks', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'potty-site-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'host'))
  mkdirSync(join(root, 'preview'))
  writeFileSync(join(root, 'host/index.html'), 'host')
  writeFileSync(join(root, 'host/a.erofs'), '0123456789')
  writeFileSync(join(root, 'preview/potty-sw.js'), 'worker')
  const site = await serveReview(root)
  t.after(site.close)
  const response = await fetch(site.origin + '/a.erofs', {
    headers: { Range: 'bytes=2-4' },
  })
  assert.equal(response.status, 206)
  assert.equal(await response.text(), '234')
  assert.equal(response.headers.get('content-range'), 'bytes 2-4/10')
  const invalid = await fetch(site.origin + '/a.erofs', {
    headers: { Range: 'bytes=-5' },
  })
  assert.equal(invalid.status, 416)
  assert.equal((await fetch(site.origin, { method: 'POST' })).status, 404)
  assert.equal(
    (await fetch(site.origin, { headers: { 'Service-Worker': 'script' } }))
      .status,
    403,
  )
  const { request } = await import('node:http')
  await new Promise<void>((resolve, reject) => {
    const req = request(
      site.origin,
      { headers: { Host: 'untrusted.invalid' } },
      (res) => {
        res.resume()
        if (res.statusCode === 404) resolve()
        else reject(Error('Unexpected Host'))
      },
    )
    req.on('error', reject)
    req.end()
  })
  const { symlinkSync } = await import('node:fs')
  symlinkSync('index.html', join(root, 'host/bad'))
  await assert.rejects(serveReview(root), /regular/)
  assert.equal(readFileSync(join(root, 'host/index.html'), 'utf8'), 'host')
})
test('revalidate only trusted scripts and styles, with variant-specific validators', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'potty-site-etag-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'host/reviews'), { recursive: true })
  mkdirSync(join(root, 'preview'))
  writeFileSync(join(root, 'host/worker.mjs'), 'worker')
  writeFileSync(join(root, 'host/worker.mjs.br'), 'compressed')
  writeFileSync(join(root, 'host/reviews/app.js'), 'untrusted')
  const site = await serveReview(root)
  t.after(site.close)
  const worker = site.origin + '/worker.mjs'
  const first = await fetch(worker, {
    headers: { 'Accept-Encoding': 'identity' },
  })
  const etag = first.headers.get('etag')
  assert.match(etag ?? '', /^"[0-9a-f]{64}"$/)
  assert.equal(first.headers.get('vary'), 'Accept-Encoding')
  assert.equal(await first.text(), 'worker')
  const headers = { 'If-None-Match': etag!, 'Accept-Encoding': 'identity' }
  const unchanged = await fetch(worker, { headers })
  assert.equal(unchanged.status, 304)
  assert.equal(await unchanged.text(), '')
  const compressed = await fetch(worker, {
    method: 'HEAD',
    headers: { ...headers, 'Accept-Encoding': 'br' },
  })
  assert.equal(compressed.status, 200)
  assert.notEqual(compressed.headers.get('etag'), etag)
  const review = await fetch(site.origin + '/reviews/app.js', { headers })
  assert.equal(review.headers.get('etag'), null)
  assert.equal(review.headers.get('cache-control'), 'private, no-store')
  assert.equal(await review.text(), 'untrusted')
  writeFileSync(join(root, 'host/worker.mjs'), 'newest')
  const updated = await fetch(worker, { headers })
  assert.equal(await updated.text(), 'newest')
  assert.notEqual(updated.headers.get('etag'), etag)
})
test('Brotli delivery honors explicit client encodings and leaves ranges and review assets alone', async (t) => {
  const { brotliCompressSync } = await import('node:zlib')
  const root = mkdtempSync(join(tmpdir(), 'potty-site-brotli-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'host/reviews'), { recursive: true })
  mkdirSync(join(root, 'preview'))
  const pack = '/' + '7'.repeat(64) + '.pack'
  const bytes = Buffer.from('public disk data '.repeat(200))
  for (const name of [pack, '/a.erofs', '/reviews/a.bin']) {
    writeFileSync(join(root, 'host', name), bytes)
    writeFileSync(join(root, 'host', name + '.br'), brotliCompressSync(bytes))
  }
  const site = await serveReview(root)
  t.after(site.close)
  for (const [name, encoding, range, br] of [
    [pack, 'br', false, true],
    [pack, 'gzip, Br, deflate', false, true],
    [pack, 'br;q=1.0, identity;q=0', false, true],
    [pack, 'br;q=0.25', false, true],
    [pack, 'identity', false, false],
    [pack, 'br;q=0', false, false],
    [pack, 'br, br;q=0', false, false],
    [pack, 'br;q=0.1234', false, false],
    [pack, 'gzip, br ; q=0.00', false, false],
    [pack, 'abr, br-foo', false, false],
    [pack, 'br', true, false],
    ['/a.erofs', 'br', false, false],
    ['/reviews/a.bin', 'br', false, false],
  ] as const) {
    const res = await fetch(site.origin + name, {
      headers: {
        'Accept-Encoding': encoding,
        ...(range && { Range: 'bytes=0-31' }),
      },
    })
    assert.equal(
      res.headers.get('content-encoding'),
      br ? 'br' : null,
      encoding,
    )
    assert.equal(
      res.headers.get('vary'),
      name === pack ? 'Accept-Encoding' : null,
    )
    assert.equal(res.status, range ? 206 : 200)
    assert.deepEqual(
      Buffer.from(await res.arrayBuffer()),
      range ? bytes.subarray(0, 32) : bytes,
    )
  }
  assert.equal((await fetch(site.origin + pack + '.br')).status, 404)
})
