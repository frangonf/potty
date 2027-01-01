import assert from 'node:assert/strict'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { reviewNginx } from '../packaging/review-nginx.mjs'
import { inventory } from '../packaging/review-offline.mjs'
import { resolveSite, sitePolicy } from '../packaging/review-policy.mjs'

// The site generators keep their own strict file lists. Install small
// stand-ins through the SDK's real installer, so a file added to or removed
// from the SDK fails here instead of in the slow browser suites.
async function installed(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'potty-installed-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const sdk = join(root, 'sdk')
  const dist = join(sdk, 'dist')
  for (const name of ['guest', 'preview'])
    mkdirSync(join(dist, name), { recursive: true })
  const entry = join(dist, 'assets.mjs')
  copyFileSync('packages/session/src/assets.mjs', entry)
  const sources: typeof import('../packages/session/src/assets.mjs') =
    await import(pathToFileURL(entry).href)
  // The installer checks its complete list before it writes a destination.
  // Supply exactly the files it asks for.
  async function install(copy: () => Promise<void>) {
    for (;;)
      try {
        return await copy()
      } catch (error) {
        const { code, path } = error as NodeJS.ErrnoException
        if (code !== 'ENOENT' || !path?.startsWith(dist + '/')) throw error
        writeFileSync(path, 'stand-in')
      }
  }
  const settings = resolveSite({
    origin: 'https://reviews.example.org',
    preview: 'https://{slot}.apps.example.net',
  })
  const site = join(root, 'site')
  const host = join(site, 'host')
  mkdirSync(host, { recursive: true })
  await install(() => sources.copyGuestAssets(join(host, 'potty')))
  await install(() =>
    sources.copyPreviewAssets(join(site, 'preview'), {
      hostOrigin: settings.origin,
    }),
  )
  // The site build adds these to the SDK files.
  for (const name of [
    'index.html',
    'main.js',
    'review.css',
    'LICENSE',
    'THIRD_PARTY.md',
    'potty/react-LICENSE',
    'potty/react-dom-LICENSE',
    'potty/scheduler-LICENSE',
  ])
    writeFileSync(join(host, name), 'stand-in')
  writeFileSync(join(host, 'config.json'), JSON.stringify(settings))
  writeFileSync(
    join(site, 'headers.json'),
    JSON.stringify(sitePolicy(settings)),
  )
  return { root, site }
}

test('a cookie set by one display cannot lock out the others', async (t) => {
  const { root, site } = await installed(t)
  const reviews = join(root, 'public/reviews')
  mkdirSync(reviews, { recursive: true })
  writeFileSync(join(reviews, '.potty-public-v1'), '')
  const tls = { cert: join(root, 'tls.pem'), key: join(root, 'tls.key') }
  const [host, display, ...rest] = reviewNginx({
    site,
    reviews,
    host: tls,
    preview: tls,
  })
    .split('\nserver {')
    .slice(2)
  assert.equal(rest.length, 0)
  assert.match(host!, /if \(\$http_cookie != ""\) \{ return 403; \}/)
  assert.doesNotMatch(display!, /cookie|proxy_pass/i)
  for (const server of [host!, display!])
    assert.match(server, /if \(\$http_authorization != ""\) \{ return 403; \}/)
})

test('the Nginx include serves every file the SDK installs', async (t) => {
  const { root, site } = await installed(t)
  const reviews = join(root, 'public/reviews')
  mkdirSync(reviews, { recursive: true })
  writeFileSync(join(reviews, '.potty-public-v1'), '')
  const tls = { cert: join(root, 'tls.pem'), key: join(root, 'tls.key') }
  const options = { site, reviews, host: tls, preview: tls }
  const include = reviewNginx(options)
  for (const area of ['host', 'preview'])
    for (const entry of readdirSync(join(site, area), {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isFile()) continue
      const file = join(entry.parentPath, entry.name)
      assert.ok(
        include.includes(
          'location = ' + file.slice(join(site, area).length) + ' {',
        ),
        file,
      )
    }
  writeFileSync(join(site, 'host/potty/extra-LICENSE'), 'stand-in')
  assert.throws(() => reviewNginx(options), /Unexpected public site asset/)
})

test('the offline kit packs every file the SDK installs', async (t) => {
  const { site } = await installed(t)
  const files = readdirSync(site, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(site.length + 1))
    .filter((name) => name !== 'headers.json')
  assert.deepEqual(inventory(site, []), files.sort())
  const extra = join(site, 'host/potty/extra-LICENSE')
  writeFileSync(extra, 'stand-in')
  assert.throws(() => inventory(site, []), /Unexpected installed asset/)
  unlinkSync(extra)
  unlinkSync(join(site, 'host/potty/fflate-LICENSE'))
  assert.throws(() => inventory(site, []), /Missing installed assets/)
})
