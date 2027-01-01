import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  copyPreviewAssets,
  previewHeaders,
} from '../packages/session/src/assets.mjs'
import { resolveSite, sitePolicy } from '../packaging/review-policy.mjs'

const preview = 'https://{slot}.apps.example.net'
const origin = 'https://review.example.org:8443'

test('only the exact workspace can frame a disposable bootstrap', () => {
  for (const hostOrigin of [
    origin,
    'https://owner.invalid',
    'http://localhost',
    'http://localhost:9000',
    'http://127.0.0.1:49152',
  ]) {
    const headers = previewHeaders({ hostOrigin })
    assert.deepEqual(headers, {
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy':
        'camera=(), microphone=(), geolocation=(), usb=(), serial=(), payment=(), display-capture=(), midi=(), accelerometer=(), gyroscope=()',
      'X-Content-Type-Options': 'nosniff',
      'X-DNS-Prefetch-Control': 'off',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self'; worker-src 'self'; frame-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors " +
        hostOrigin,
    })
    assert.notEqual(headers, previewHeaders({ hostOrigin }))
    assert.deepEqual(
      sitePolicy({
        origin: hostOrigin,
        preview,
        local: true,
        relay: 'https://relay.example.org',
      }).preview,
      headers,
    )
  }
  const policy = sitePolicy(resolveSite({ origin, preview }))
  assert.notDeepEqual(policy.host, policy.preview)
  assert.match(policy.host['Content-Security-Policy'], /frame-ancestors 'none'/)
})

test('asset installation and display headers reject the same malformed origins before writing', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'potty-header-rejections-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const hostOrigin of [
    '',
    'null',
    'https://owner.invalid/',
    'https://owner.invalid/#x',
    'https://name@owner.invalid',
    'https://owner.invalid?query',
    'https://owner.invalid:443',
    'https://Owner.invalid',
    'https://*.example.org',
    'https://owner.invalid:0',
    'https://owner.invalid:65536',
    'https://owner.invalid\r\n',
    'https://owner.invalid; extra',
    'https://owner.invalid.',
    'https://.invalid',
    'https://owner..invalid',
    'https://-owner.invalid',
    'https://owner-.invalid',
    'https://' + 'x'.repeat(64) + '.invalid',
    'https://' + 'aa.'.repeat(84) + 'invalid',
    'http://owner.invalid',
    'http://0.0.0.0:8000',
    'http://localhost.evil.invalid',
    'http://127.1:9999',
    'http://127.0.0.2',
    'ws://localhost:8000',
  ]) {
    assert.throws(
      () => previewHeaders({ hostOrigin }),
      /trusted HTTPS/,
      hostOrigin,
    )
    await assert.rejects(
      copyPreviewAssets(join(root, 'site'), { hostOrigin }),
      /trusted HTTPS/,
      hostOrigin,
    )
    assert.throws(
      () => resolveSite({ origin: hostOrigin, preview }),
      /HTTPS/,
      hostOrigin,
    )
  }
  assert.deepEqual(readdirSync(root), [])
})

test('site resolution checks the final display hostname with a full slot', () => {
  const suffix = 'abcd.'.repeat(44) + 'example.net'
  assert.throws(
    () => resolveSite({ origin, preview: 'https://{slot}.' + suffix }),
    /HTTPS/,
  )
})
