import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { servePreview } from '../packaging/preview-server.mjs'

const home = mkdtempSync(join(tmpdir(), 'preview-'))
const server = await servePreview()
let browser
try {
  const origin = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: ['--no-proxy-server'],
  })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (req) => {
    if (new URL(req.url()).origin !== origin) errors.push(req.url())
  })
  page.setDefaultTimeout(45000)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const before = page.locator('#before pre')
  const screen = page.locator('#after pre')
  const visible = (el, hasText) =>
    el.filter({ hasText }).waitFor({ state: 'attached' })
  const status = page.locator('#status')
  try {
    await page.goto(origin)
    assert.equal(page.workers().length, 0)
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
    await page.locator('#after textarea').press('q')
    await visible(status, 'Exited')
    await button('Start').click()
    await button('Stop').click()
    await visible(status, 'Stopped')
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
