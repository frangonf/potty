// Exercise Next's production server via the same isolated SDK preview as a PR.
import assert from 'node:assert/strict'
import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { buildNext } from '../packaging/review-next.mjs'
import { serveReview } from '../packaging/review-server.mjs'
import { outputDirectory } from './fixture.mjs'

outputDirectory()
assert(lstatSync('.potty-dev').isDirectory())
const work = mkdtempSync(resolve('.potty-dev', 'review-next-'))
let browser: Browser | undefined
let site: Awaited<ReturnType<typeof serveReview>> | undefined
try {
  const out = join(work, 'example')
  const result = await buildNext(out, { site: true })
  const { id, sha256, bytes, files } = result
  assert.match(id, /^[a-f0-9]{64}$/)
  assert.equal(result.runtime, 'node')
  assert.deepEqual(result.services, ['next'])
  assert(bytes > 0 && bytes <= 64 * 1024 * 1024)
  assert(files > 0 && files <= 4096)
  const notices = readFileSync(join(out, 'project/dist/notices.txt'), 'utf8')
  for (const name of [
    'next 16.5.3 (MIT)',
    'react 19.3.1 (MIT)',
    '@swc/helpers 0.5.24 (Apache-2.0)',
    'caniuse-lite 1.0.30001835 (CC-BY-4.0)',
    'next/dist/compiled/@vercel/nft/LICENSE',
  ])
    assert(notices.includes(name), name)
  const artifact = readFileSync(join(out, 'next.bin'))
  assert(!artifact.includes(work) && !artifact.includes(process.cwd()))
  const server = join(out, 'project/server')
  for (const entry of readdirSync(server, {
    recursive: true,
    withFileTypes: true,
  })) {
    assert(entry.isFile() || entry.isDirectory())
    assert(!/\.(?:node|so|wasm|map|pem|key)$|^\./.test(entry.name))
  }
  assert.throws(
    () => lstatSync(join(server, 'build/server/preview-props.json')),
    /ENOENT/,
  )
  const prerender = JSON.parse(
    readFileSync(join(server, 'build/prerender-manifest.json'), 'utf8'),
  )
  assert.equal(prerender.preview, undefined)
  await assert.rejects(buildNext(out), /exist/i)
  const repeat = await buildNext(join(work, 'repeat'))
  assert.equal(
    repeat.sha256,
    sha256,
    'Independent builds must not retain compile-time identities',
  )
  site = await serveReview(join(out, 'site'))
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: work, TMPDIR: work, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    ],
  })
  const page = await browser.newPage({ viewport: { width: 1160, height: 850 } })
  page.setDefaultTimeout(150000)
  const errors: string[] = []
  const origin = site.origin
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      url.origin !== origin &&
      !(
        url.protocol === 'http:' &&
        /^[a-f0-9-]{36}\.localhost$/.test(url.hostname) &&
        url.port === new URL(origin).port
      )
    )
      errors.push('Request outside the synthetic review')
  })
  if (process.env.POTTY_TRACE === '1') {
    page.on('console', (message) =>
      console.error(message.type(), message.text().slice(-800)),
    )
    page.on('requestfailed', (req) =>
      console.error('request failed', new URL(req.url()).pathname),
    )
    page.on('pageerror', (error) => console.error(error.message))
  }
  const click = async (name: string) =>
    page.getByRole('button', { name, exact: true }).click()
  await page.goto(origin + '/?review=' + id)
  assert.equal(page.workers().length, 0)
  await click('Start review')
  const frame = page
    .getByTestId('primary')
    .frameLocator('iframe')
    .frameLocator('iframe')
  const main = frame.locator('main')
  try {
    await Promise.race([
      main.waitFor(),
      page
        .getByRole('alert')
        .first()
        .waitFor()
        .then(async () => {
          throw Error((await page.locator('body').innerText()).slice(-1400))
        }),
    ])
  } catch (error) {
    console.error((await page.locator('body').innerText()).slice(-1400))
    throw error
  }
  assert.equal(page.workers().length, 1)
  await frame.getByRole('heading', { name: 'Orion Nebula' }).waitFor()
  const check = await main.evaluate(async () => {
    // Parse another SSR response as inert markup before React can hydrate it.
    const response = await fetch('/?target=moon', {
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
    })
    const raw = await response.text()
    const html = new DOMParser().parseFromString(raw, 'text/html')
    const data = JSON.parse(html.getElementById('__NEXT_DATA__')!.textContent!)
    return {
      status: response.status,
      heading: html.querySelector('h1')!.textContent,
      duration: html.querySelector('output')!.textContent,
      ssr: data.gssp,
      build: data.buildId,
      guest: data.props.pageProps.guest,
    }
  })
  assert.deepEqual(check, {
    status: 200,
    heading: 'The Moon',
    duration: '20 seconds',
    ssr: true,
    build: 'potty-next-pages-v1',
    guest: 'linux arm64',
  })
  const total = async (text: string) =>
    frame.getByText(text, { exact: true }).waitFor({ timeout: 20000 })
  const add = frame.getByRole('button', { name: 'Add exposure', exact: true })
  await total('60 seconds')
  await add.click({ timeout: 30000 })
  await total('90 seconds')
  await frame.getByRole('link', { name: 'The Moon', exact: true }).click()
  await frame
    .getByRole('heading', { name: 'The Moon' })
    .waitFor({ timeout: 30000 })
  await total('20 seconds')
  await add.click({ timeout: 30000 })
  await total('30 seconds')
  await page.setViewportSize({ width: 390, height: 844 })
  assert(
    await main.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  )
  await click('Stop')
  await click('Stop review')
  await page
    .getByRole('button', { name: 'Start review', exact: true })
    .waitFor()
  assert.equal(page.workers().length, 0)
  assert.equal(await page.locator('iframe').count(), 0)
  assert.deepEqual(errors, [])
  console.log(
    JSON.stringify({
      sha256,
      bytes,
      files,
      guest: check.guest,
      ssr: true,
      hydrated: true,
      navigation: true,
      disposed: true,
    }),
  )
} finally {
  await browser?.close()
  await site?.close()
  rmSync(work, { force: true, recursive: true })
}
