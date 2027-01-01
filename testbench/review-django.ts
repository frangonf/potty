// Standalone browser acceptance. Only the public session SDK sees the guest.
import assert from 'node:assert/strict'
import { lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { serveReview } from '../packaging/review-server.mjs'
import { buildWorkshop } from '../packaging/review-django.mjs'
import { outputDirectory } from './fixture.mjs'

outputDirectory()
assert(lstatSync('.potty-dev').isDirectory())
// Dependency updates change this version. The notice must follow it.
const { svelte } = JSON.parse(
  readFileSync('examples/review-django/package.json', 'utf8'),
).dependencies
assert.match(svelte, /^\d+\.\d+\.\d+$/)
const work = mkdtempSync(resolve('.potty-dev', 'workshop-'))
let browser: Browser | undefined
let lab: Awaited<ReturnType<typeof serveReview>> | undefined
try {
  const path = join(work, 'build')
  const result = await buildWorkshop(path)
  assert.deepEqual(
    await buildWorkshop(join(work, 'repeat'), { artifactOnly: true }),
    result,
  )
  assert.deepEqual(result.services, ['capacity', 'workshops'])
  assert.equal(result.runtime, 'fastapi')
  assert(result.bytes > 0 && result.bytes <= 64 * 1024 * 1024)
  const notices = readFileSync(join(path, 'project/dist/licenses.txt'), 'utf8')
  for (const name of [
    'svelte ' + svelte + ' (MIT)',
    'esm-env 1.2.2 (MIT)',
    'clsx 2.1.1 (MIT)',
    'django LICENSE',
    'django LICENSE.python',
    'sqlparse LICENSE',
    'asgiref LICENSE',
    'rust-MIT.txt',
    'musl.txt',
  ])
    assert(notices.includes('\n' + name + '\n'), name)
  assert.throws(() => readFileSync(join(path, 'site/host/seed.db')))
  await assert.rejects(buildWorkshop(path), /exist/i)
  lab = await serveReview(join(path, 'site'))
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: work, TMPDIR: work, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    ],
  })
  const page = await browser.newPage({ viewport: { width: 1080, height: 840 } })
  page.setDefaultTimeout(150000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      url.origin !== lab!.origin &&
      !(
        url.protocol === 'http:' &&
        /^[a-f0-9-]{36}\.localhost$/.test(url.hostname) &&
        url.port === new URL(lab!.origin).port
      )
    )
      errors.push('Request outside the synthetic workshop')
  })
  if (process.env.POTTY_TRACE === '1')
    page.on('console', (message) =>
      console.error(message.type(), message.text().slice(-800)),
    )
  await page.goto(lab.origin)
  const action = async (name: string) => {
    await page.getByRole('button', { name, exact: true }).click()
    const output = page.locator('output')
    await output.filter({ hasText: /ready|failed|disposed/ }).waitFor()
    assert.equal(
      await output.innerText(),
      name === 'Stop' ? 'disposed' : 'ready',
    )
  }
  assert.equal(page.workers().length, 0)
  assert.equal(await page.locator('iframe').count(), 0)
  await action('Start')
  assert.equal(page.workers().length, 1)
  const app = page.frameLocator('main iframe').frameLocator('iframe')
  const main = app.locator('main')
  const count = async (n: number) =>
    app
      .getByText(n + ' seats left', { exact: true })
      .waitFor({ timeout: 20000 })
  const reserve = app.getByRole('button', { name: 'Reserve Hand-thrown bowls' })
  const release = app.getByRole('button', { name: 'Release Hand-thrown bowls' })
  await app.getByRole('heading', { name: 'Saturday workshops' }).waitFor()
  await count(9)
  const checks = await main.evaluate(async () => {
    async function hold(body: string, confirm = true, key = 1) {
      const headers = new Headers({ 'Content-Type': 'application/json' })
      if (confirm) headers.set('X-Workshop-Action', 'seat')
      const result = await fetch('/workshops/' + key, {
        method: 'POST',
        headers,
        body,
      })
      await result.text()
      return result.status
    }
    const get = async (path: string) => {
      const response = await fetch(path)
      return { status: response.status, body: await response.json() }
    }
    return {
      data: await get('/workshops'),
      capacity: await get('/capacity?seats=8&used=5'),
      oversized: await get('/capacity?seats=8&used=99'),
      missing: await hold('{"held":true}', false),
      invalid: await hold('{"held":1}'),
      soldOut: await hold('{"held":true}', true, 2),
      unknown: await hold('{"held":true}', true, 4),
      malformed: await hold('not JSON'),
    }
  })
  assert.equal(checks.data.status, 200)
  assert.equal(checks.data.body.workshops.length, 3)
  assert.equal(checks.data.body.arch, 'aarch64')
  assert.equal(checks.data.body.django, '5.2.20')
  assert.equal(checks.data.body.compiled, true)
  assert.match(checks.data.body.sqlite, /^3\./)
  assert.equal(checks.capacity.status, 200)
  assert.deepEqual(checks.capacity.body, {
    remaining: 3,
    arch: 'aarch64',
    os: 'linux',
  })
  assert.equal(checks.oversized.status, 400)
  assert.equal(checks.missing, 403)
  assert.equal(checks.invalid, 400)
  assert.equal(checks.soldOut, 409)
  assert.equal(checks.unknown, 404)
  assert.equal(checks.malformed, 400)
  await reserve.click()
  await release.waitFor()
  await count(8)
  if (process.env.POTTY_TRACE === '1')
    await page.screenshot({
      path: join('.potty-dev', 'review-django-desktop.png'),
    })
  await action('Restart Django')
  await release.waitFor()
  await count(8)
  await page.setViewportSize({ width: 390, height: 844 })
  assert(
    await main.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  )
  if (process.env.POTTY_TRACE === '1')
    await page.screenshot({
      path: join('.potty-dev', 'review-django-mobile.png'),
    })
  await release.click()
  await count(9)
  await reserve.click()
  await count(8)
  await action('Reset')
  await reserve.waitFor()
  await count(9)
  await action('Stop')
  assert.equal(await page.locator('iframe').count(), 0)
  const deadline = Date.now() + 10000
  while (page.workers().length && Date.now() < deadline)
    await new Promise((r) => setTimeout(r, 50))
  assert.equal(page.workers().length, 0)
  assert(
    await page.getByRole('button', { name: 'Start', exact: true }).isEnabled(),
  )
  await action('Start')
  await count(9)
  await action('Stop')
  await page.waitForFunction(() => document.querySelector('iframe') === null)
  assert.deepEqual(errors, [])
  console.log(
    JSON.stringify({
      ...result,
      django: checks.data.body.django,
      sqlite: checks.data.body.sqlite,
      rust: checks.capacity.body,
      restart: true,
      reset: true,
      disposed: true,
    }),
  )
} finally {
  await browser?.close()
  await lab?.close()
  rmSync(work, { force: true, recursive: true })
}
