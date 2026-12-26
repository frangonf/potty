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
  page.setDefaultTimeout(20000)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const screen = page.locator('#after pre')
  const visible = (el, hasText) =>
    el.filter({ hasText }).waitFor({ state: 'attached' })
  const status = page.locator('#status')
  try {
    await page.goto(origin)
    assert.equal(page.workers().length, 0)
    await button('Start').click()
    await visible(screen, 'Selected 1')
    await page.locator('#after textarea').press('ArrowDown')
    await visible(screen, /Failed +exit 7/)
    await page.locator('#after textarea').press('q')
    await visible(status, 'Exited')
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
