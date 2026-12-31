import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, type Locator } from 'playwright-core'
import { servePreview } from '../packaging/preview-server.mjs'

const home = mkdtempSync(join(tmpdir(), 'preview-'))
const server = await servePreview()
let browser
try {
  const address = server.address()
  assert(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: ['--no-proxy-server'],
  })
  const page = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (req) => {
    if (new URL(req.url()).origin !== origin) errors.push(req.url())
  })
  page.setDefaultTimeout(45000)
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const before = page.locator('#before pre')
  const screen = page.locator('#after pre')
  const visible = (el: Locator, hasText: string | RegExp) =>
    el.filter({ hasText }).waitFor({ state: 'attached' })
  const status = page.locator('#status')
  try {
    await page.goto(origin)
    assert.equal(page.workers().length, 0)
    assert(await page.locator('#review').isHidden())
    await button('Start').click()
    await visible(status, 'Screens match')
    await visible(screen, 'Selected 1')
    await visible(before, 'Selected 1')
    assert.equal(page.workers().length, 2)
    await page.locator('#after textarea').press('ArrowDown')
    await visible(screen, /Failed +exit 7/)
    await visible(before, /Passed +exit 7/)
    await visible(status, /Changed row 8$/)
    await page.screenshot({ path: 'dist/dispatch.png', fullPage: true })
    // The third job occupies zero-based terminal row 5 at 21px per row.
    await page.locator('#after canvas').click({ position: { x: 65, y: 115 } })
    await visible(before, 'Selected 3')
    await visible(screen, 'Selected 3')
    await page.getByLabel('Link input').uncheck()
    await page.locator('#before textarea').press('Home')
    await visible(before, 'Selected 1')
    assert.match(await screen.innerText(), /Selected 3/)
    await page.setViewportSize({ width: 760, height: 900 })
    await button('Replay scenario').click()
    await visible(status, /Changed row 8$/)
    await visible(before, /Passed +exit 7/)
    await visible(screen, /Failed +exit 7/)
    const checks = page.locator('#trace details')
    await checks.last().waitFor({ timeout: 5000 })
    assert.equal(await checks.count(), 4)
    assert.deepEqual(
      await checks.evaluateAll((nodes) => nodes.map((el) => el.dataset.result)),
      ['match', 'changed', 'match', 'changed'],
    )
    assert.equal(
      await page.locator('#trace details[open]').getAttribute('id'),
      'step-1',
    )
    await visible(page.locator('#first-change'), 'First change at step 1')
    assert.match(await checks.nth(1).innerText(), /Changed row 8/)
    assert.equal(await checks.nth(1).locator('mark').count(), 2)
    assert.deepEqual(await checks.nth(1).locator('mark').allTextContents(), [
      'Passed',
      'Failed',
    ])
    await checks.nth(2).locator('summary').click()
    await visible(checks.nth(2).locator('pre').last(), 'Package release')
    const downloaded = page.waitForEvent('download')
    await button('Save review').click()
    const file = resolve('dist/dispatch-review.html')
    await (await downloaded).saveAs(file)
    const html = readFileSync(file, 'utf8')
    assert.doesNotMatch(
      html,
      /<script|<iframe|<form|<input|<canvas|<img|<object|<link|https?:|file:/i,
    )
    const builds = JSON.parse(readFileSync('dist/preview/builds.json', 'utf8'))
    for (const build of builds) assert(html.includes(build.sha256))
    const local = await browser.newPage({
      viewport: { width: 380, height: 820 },
    })
    let requests = 0
    local.on('request', (req) => {
      if (req.url() !== pathToFileURL(file).href) requests++
    })
    await local.context().setOffline(true)
    await local.goto(pathToFileURL(file).href)
    assert.equal(await local.locator('details').count(), 4)
    await visible(local.locator('#step-1 mark').last(), 'Failed')
    await visible(local.locator('#step-1 summary code'), 'Passed → Failed')
    assert.deepEqual(
      await local.locator('details > small').allTextContents(),
      Array(2).fill('Row 8, column 13 · foreground #7ce5ce → #ff846f'),
    )
    assert.deepEqual(
      await local.locator('section small').allTextContents(),
      Array(8).fill('56 × 14 · alternate · cursor hidden · mouse on'),
    )
    await local.locator('#step-3 summary').click()
    await visible(local.locator('#step-3 mark').first(), 'Passed')
    assert(
      await local.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    )
    assert.equal(local.workers().length, 0)
    assert.equal(requests, 0)
    await local.close()
    await page.locator('#after textarea').press('q')
    await visible(status, 'Exited')
    await button('Start').click()
    await button('Stop').click()
    await visible(status, 'Stopped')
    assert(await page.locator('#review').isHidden())
    assert.equal(await checks.count(), 0)
    await page
      .context()
      .route('**/after.bin', (route) => route.fulfill({ body: 'modified' }))
    await button('Start').click()
    await visible(status, 'digest mismatch')
    assert.equal(await page.locator('canvas').count(), 0)
    assert.deepEqual(errors, [])
    console.log(
      'Verified Dispatch input, exit and digest enforcement in Chromium',
    )
  } catch (e) {
    console.error(await page.locator('main').innerText(), errors)
    throw e
  }
} finally {
  await browser?.close()
  server.close()
  rmSync(home, { recursive: true, force: true })
}
