// Exercise the Linux Qt Widgets editor in a fresh browser without a host file bridge.
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { serveGraphics } from '../packaging/graphics-server.mjs'
import { browserMemory } from './browser-memory.ts'
import { outputDirectory } from './fixture.mjs'

outputDirectory()
const reports = mkdtempSync(resolve('.potty-dev/widgets-'))
console.log('Graphics captures', reports)
const home = mkdtempSync(join(reports, 'test-'))
const lab = await serveGraphics(process.argv[2] ?? 'dist/graphics')
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  env: { HOME: home, TMPDIR: home, PATH: process.env.PATH, LANG: 'C.UTF-8' },
  args: [
    '--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
  ],
})
const context = await browser.newContext({
  viewport: { width: 1280, height: 1080 },
  hasTouch: true,
  serviceWorkers: 'block',
})
const errors: string[] = []
let corrupt = false,
  ranges = 0,
  bytes = 0
context.setDefaultTimeout(7500)
context.on('weberror', (e) => errors.push(String(e.error())))
await context.route('**/*', (route) => {
  const url = new URL(route.request().url())
  if (url.origin !== lab.origin) {
    errors.push('Unexpected request to ' + url.origin)
    return route.abort()
  }
  if (corrupt && url.pathname === '/editor')
    return route.fulfill({ body: 'changed' })
  return route.continue()
})
context.on('response', (res) => {
  if (new URL(res.url()).pathname !== '/qt.erofs') return
  const length = Number(res.headers()['content-length'])
  if (res.status() !== 206 || !length || length > 512 * 1024)
    errors.push('Unbounded Qt disk request')
  ranges++
  bytes += length
})
const page = await context.newPage()
const shot = (name: string) =>
  page.screenshot({ path: join(reports, name + '.png'), fullPage: true })
const canvas = page.locator('canvas')
const status = (pattern: RegExp, timeout = 7500) =>
  page
    .locator('#result')
    .filter({ hasText: pattern })
    .waitFor({ state: 'attached', timeout })
const click = (id: string) => page.locator('#' + id).click()
const pixels = async () => hash('sha256', await canvas.screenshot())
const press = (key: string) => page.keyboard.press(key)
async function position(x: number, y: number) {
  const box = await canvas.boundingBox()
  assert.ok(box)
  return [
    box.x + (x * box.width) / 800,
    box.y + (y * box.height) / 450,
  ] as const
}
async function tap(x: number, y: number) {
  await page.mouse.click(...(await position(x, y)))
}
async function drag(x: number, y: number, dx: number, dy: number) {
  await page.mouse.move(...(await position(x, y)))
  await page.mouse.down()
  await page.mouse.move(...(await position(x + dx, y + dy)), { steps: 6 })
  await page.mouse.up()
}
async function desk(x: number, y: number) {
  await page.waitForFunction(
    ([x, y]: [number, number]) => {
      const rgb = document
        .querySelector('canvas')!
        .getContext('2d')!
        .getImageData(x, y, 1, 1).data
      return rgb[0] === 200 && rgb[1] === 216 && rgb[2] === 213
    },
    [x, y] as [number, number],
  )
}
async function frameAfter(action: () => Promise<void>) {
  const before = await canvas.getAttribute('data-frames')
  await action()
  await page.waitForFunction(
    (before) => document.querySelector('canvas')?.dataset.frames !== before,
    before,
  )
}
async function stop() {
  const workers = page.workers()
  assert.equal(workers.length, 1)
  await Promise.all([workers[0]!.waitForEvent('close'), click('stop')])
  await page.locator('#status').filter({ hasText: 'Stopped' }).waitFor()
  assert.equal(page.workers().length, 0)
}
try {
  await page.goto(lab.origin)
  await page.selectOption('#resolution', '800')
  await page.selectOption('#app', 'editor')
  assert.equal(bytes, 0)
  assert.equal(page.workers().length, 0)
  const boot = performance.now()
  await click('start')
  await page
    .locator('#status')
    .filter({ hasNotText: 'Starting' })
    .waitFor({ timeout: 90000 })
  assert.equal(await page.locator('#status').textContent(), 'Running')
  await status(/^Document 1 · 1 open .*Saved$/)
  assert(await page.locator('#resolution').isDisabled())
  const initialCount = await page.locator('#result').textContent()
  const initial = await pixels()
  const readyMs = Math.round(performance.now() - boot)
  const initialBytes = bytes
  assert.ok(bytes > 0)
  await shot('open')
  await canvas.focus()
  await press('Control+a')
  const edit = performance.now()
  await press('Shift+p')
  await status(/1 character · 0 selected · Modified$/)
  const editMs = Math.round(performance.now() - edit)
  await page.keyboard.type('ines')
  await status(/5 characters · 0 selected · Modified$/)
  assert.notEqual(await pixels(), initial)
  await press('Control+s')
  await status(/5 characters · 0 selected · Saved$/)
  await press('Control+f')
  await status(/Dialog$/)
  await frameAfter(() => page.keyboard.type('pine'))
  await shot('find')
  await press('Enter')
  await status(/4 selected · Saved$/)
  await press('Backspace')
  await status(/1 character · 0 selected · Modified$/)
  await press('Control+z')
  await status(/5 characters .*Saved$/)
  await press('Control+y')
  await status(/1 character · 0 selected · Modified$/)
  await press('Control+z')
  await status(/5 characters .*Saved$/)
  // Close the saved file using a real native menu. Reopen through the
  // toolbar. Loading the five characters requires a working guest file.
  await frameAfter(() => tap(24, 12))
  await shot('menu')
  await tap(50, 105)
  await status(/^No documents open$/)
  await tap(96, 44)
  await status(/Dialog$/)
  await press('Enter')
  await status(/^Document 1 · 1 open · 5 characters · 0 selected · Saved$/)
  // Select three actual glyphs by dragging over them, then undo the cut.
  await drag(18, 110, 26, 0)
  await status(/3 selected · Saved$/)
  await press('Delete')
  await status(/2 characters · 0 selected · Modified$/)
  await press('Control+z')
  await status(/5 characters .*Saved$/)
  await tap(32, 38)
  await status(/^Document 2 · 2 open · 0 characters/)
  await page.keyboard.type('fog')
  await status(/^Document 2 · 2 open · 3 characters/)
  await page.keyboard.type(' on the trail')
  await press('Enter')
  await page.keyboard.type('two foxes in the clearing')
  await status(/^Document 2 · 2 open · 42 characters/)
  await shot('tiles')
  // Resize the left window, revealing the green desktop underneath.
  await drag(398, 200, -85, 0)
  await desk(372, 200)
  await shot('resized')
  await drag(170, 73, 55, 0)
  await desk(20, 120)
  await shot('moved')
  await frameAfter(() => tap(435, 44))
  await tap(510, 156)
  await status(/^Document 1 · 2 open · 5 characters/)
  await press('End')
  await press('Period')
  await status(/^Document 1 · 2 open · 6 characters/)
  await press('Tab')
  assert(!(await canvas.evaluate((e) => e === document.activeElement)))
  const memory = await browserMemory(await browser.newBrowserCDPSession())
  const totalRanges = ranges,
    totalBytes = bytes
  await stop()
  await page.selectOption('#resolution', '480')
  await click('start')
  await status(/^Document 1 · 1 open .*Saved$/, 90000)
  assert.equal(await page.locator('#result').textContent(), initialCount)
  assert.equal(await canvas.getAttribute('width'), '480')
  // The linuxfb surface must cover the selected screen, including the
  // lower right corner. A 320x180 window in a 480x270 mode is unusable.
  await page.waitForFunction(() => {
    const canvas = document.querySelector('canvas')!
    return canvas.getContext('2d')!.getImageData(470, 260, 1, 1).data[0]! > 0
  })
  await shot('small')
  await stop()
  const before = bytes
  corrupt = true
  await click('start')
  await page.locator('#status').filter({ hasText: 'digest mismatch' }).waitFor()
  assert.equal(bytes, before)
  assert.equal(page.workers().length, 0)
  assert.deepEqual(errors, [])
  console.log(
    JSON.stringify({
      chromium: browser.version(),
      readyMs,
      editMs,
      initialBytes,
      ranges: totalRanges,
      bytes: totalBytes,
      memory,
    }),
  )
} catch (error) {
  await shot('failure')
  console.log(
    await page.locator('#status').innerText(),
    await page.locator('#result').textContent(),
    errors,
  )
  throw error
} finally {
  await browser.close()
  await lab.close()
  rmSync(home, { recursive: true, force: true })
}
