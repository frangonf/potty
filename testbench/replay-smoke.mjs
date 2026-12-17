// Drive an exported file in an offline browser with a controlled playback clock.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import { htmlReplay } from '../dist/runtime/apps/cli/replay.mjs'
import { loadWasm } from '../dist/runtime/packages/sidecar/vt.mjs'

const { createTerminal } = await loadWasm(process.env.POTTY_VT_WASM)
const terminal = createTerminal({ cols: 40, rows: 8, scrollbackLimit: 0 })
const base = mkdtempSync('/tmp/potty-replay-')
let browser
try {
  const file = join(base, 'offline recording.html')
  const frame = (ms, text) => {
    terminal.feed(Buffer.from('\x1b[2J\x1b[H' + text))
    return { ms, snapshot: terminal.snapshot({ includeCells: true }) }
  }
  const first = frame(0, 'start café 界')
  terminal.resize(60, 12)
  htmlReplay([first, frame(1000, 'done')], file)
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: base, TMPDIR: base, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
  })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') })
  await page.clock.pauseAt(new Date('2026-01-01T00:01:00Z'))
  await page.goto(pathToFileURL(file).href)
  const slider = page.getByRole('slider', { name: 'Frame' })
  const button = page.getByRole('button')
  async function check(text, size, action) {
    assert.equal(
      await page.getByRole('status').innerText(),
      'Offline replay · Read only',
    )
    assert.doesNotMatch(
      await page.locator('body').innerText(),
      /Connecting|Ctrl\+C interrupts/,
    )
    assert.equal(await page.getByLabel('Replay selection').isEditable(), false)
    assert.equal(
      (
        await page.getByLabel('Terminal screen', { exact: true }).textContent()
      ).trim(),
      text,
    )
    assert.ok((await page.locator('#time').innerText()).endsWith(size))
    assert.equal(await button.innerText(), action)
  }
  await check('start café 界', '40 × 8', 'Play')
  await button.click()
  await check('start café 界', '40 × 8', 'Pause')
  await button.click()
  await page.clock.runFor(1500)
  await check('start café 界', '40 × 8', 'Play')
  await slider.press('End')
  await check('done', '60 × 12', 'Play')
  await button.click()
  await check('start café 界', '40 × 8', 'Pause')
  await page.clock.runFor(1000)
  await check('done', '60 × 12', 'Play')
  await slider.press('Home')
  await check('start café 界', '40 × 8', 'Play')
  assert.deepEqual(errors, [])
  console.log('Offline HTML replay passed')
} finally {
  terminal.dispose()
  await browser?.close()
  rmSync(base, { recursive: true, force: true })
}
