// Exercise two GTK clients, a window manager and X11 in offline Linux.
// Only the demo's public controls, live status and canvas are observed.
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { serveGraphics } from '../packaging/graphics-server.mjs'
import { browserMemory } from './browser-memory.ts'
import { outputDirectory } from './fixture.mjs'

const directory = process.argv[2] ?? 'dist/graphics'
const inventory = JSON.parse(
  readFileSync(join(directory, 'notices/gtk-inventory.json'), 'utf8'),
)
const paths = readFileSync(join(directory, 'notices/gtk-closure.txt'), 'utf8')
  .trim()
  .split('\n')
assert.deepEqual(
  inventory.outputs.map((item: { path: string }) => item.path),
  paths,
)
for (const item of inventory.outputs) {
  assert.ok(
    item.licenses.length &&
      item.derivation.endsWith('.drv') &&
      item.sources.length,
  )
}
for (const dependency of ['jwm-', 'xvfb-', 'gtk+3-', 'libxtst-', 'libxdamage-'])
  assert(paths.some((path) => path.includes('-' + dependency)))
assert.match(inventory.nixpkgs.rev, /^[a-f0-9]{40}$/)
assert.equal(
  inventory.image.sha256,
  hash('sha256', readFileSync(join(directory, 'gtk.erofs'))),
)
const notices = readFileSync(join(directory, 'notices/gtk-notices.txt'), 'utf8')
for (const name of [
  'dejavu-',
  'gtk-',
  'jwm-',
  'libX11-',
  'libXtst-',
  'libXdamage-',
  'xorg-server-',
])
  assert(notices.includes('----- ' + name))

outputDirectory()
const reports = mkdtempSync(resolve('.potty-dev/gtk-lab-'))
console.log('Graphics captures', reports)
const home = mkdtempSync(join(reports, 'profile-'))
const lab = await serveGraphics(directory)
let browser: Browser | undefined
try {
  assert.equal(
    (await fetch(lab.origin + '/notices/gtk-inventory.json')).status,
    404,
  )
  assert.equal((await fetch(lab.origin + '/gtk.erofs')).status, 416)
  browser = await chromium.launch({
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
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== lab.origin || url.pathname === '/qt.erofs') {
      errors.push('Unexpected request ' + url)
      return route.abort()
    }
    if (corrupt && url.pathname === '/gtk.erofs') {
      const response = await route.fetch()
      const body = await response.body()
      body[0] = body[0]! ^ 1
      return route.fulfill({ response, body })
    }
    return route.continue()
  })
  context.on('response', (res) => {
    if (new URL(res.url()).pathname !== '/gtk.erofs') return
    const length = Number(res.headers()['content-length'])
    if (res.status() !== 206 || !length || length > 512 * 1024)
      errors.push('Unbounded GTK disk response')
    ranges++
    bytes += length
  })
  const page = await context.newPage()
  const canvas = page.locator('canvas')
  const result = page.locator('#result')
  const status = page.locator('#status')
  const shot = (name: string) =>
    page.screenshot({ path: join(reports, name + '.png'), fullPage: true })
  const press = (key: string) => page.keyboard.press(key)
  const click = (id: string) => page.locator('#' + id).click()
  async function point(x: number, y: number) {
    const box = await canvas.boundingBox()
    assert(box)
    return [
      box.x + (x * box.width) / 800,
      box.y + (y * box.height) / 450,
    ] as const
  }
  async function tap(x: number, y: number) {
    await page.mouse.click(...(await point(x, y)))
  }
  async function drag(x: number, y: number, dx: number, dy: number) {
    await page.mouse.move(...(await point(x, y)))
    await page.mouse.down()
    await page.mouse.move(...(await point(x + dx, y + dy)), { steps: 6 })
    await page.mouse.up()
  }
  async function pixel(x: number, y: number, colour: number) {
    await page.waitForFunction(
      ([x, y, colour]: [number, number, number]) => {
        const p = document
          .querySelector('canvas')!
          .getContext('2d')!
          .getImageData(x, y, 1, 1).data
        return p[0]! * 65536 + p[1]! * 256 + p[2]! === colour
      },
      [x, y, colour] as [number, number, number],
    )
  }
  const expect = (text: string, timeout = 7500) =>
    result.filter({ hasText: text }).waitFor({ state: 'attached', timeout })
  async function start() {
    await click('start')
    await status.filter({ hasNotText: 'Starting' }).waitFor({ timeout: 90000 })
    assert.equal(await status.textContent(), 'Running')
    await expect('#267568 · 0 saved', 30000)
    const pids = /^Mixer (\d+) · Swatches (\d+)/.exec(
      (await result.textContent()) ?? '',
    )
    assert(pids)
    assert.notEqual(pids[1], pids[2])
    await pixel(88, 100, 0x267568)
    await pixel(680, 45, 0xdbe6dd)
    assert.equal(page.workers().length, 1)
  }
  async function stop() {
    const worker = page.workers()[0]!
    await Promise.all([worker.waitForEvent('close'), click('stop')])
    await status.filter({ hasText: 'Stopped' }).waitFor()
    assert.equal(page.workers().length, 0)
  }
  try {
    await page.goto(lab.origin)
    await page.selectOption('#app', 'palette')
    assert.equal(await page.inputValue('#resolution'), '800')
    assert(await page.locator('#resolution').isDisabled())
    assert.equal(page.workers().length, 0)
    assert.equal(bytes, 0)
    const startTime = performance.now()
    await start()
    const readyMs = Math.round(performance.now() - startTime)
    const initialBytes = bytes
    assert.ok(initialBytes > 0)
    await shot('open')
    // Type into the GTK Entry. Enter must deliver one sample to the
    // independent swatch window. Its pixels must change as well.
    await tap(210, 186)
    await press('Control+a')
    await page.keyboard.type('zz')
    await press('Enter')
    await expect('Enter six hex digits · 0 saved')
    await press('Control+a')
    await page.keyboard.type('1155aa')
    await expect('#1155AA · 0 saved')
    const sent = performance.now()
    await press('Enter')
    await expect('#1155AA · 1 saved')
    await pixel(88, 100, 0x1155aa)
    await pixel(485, 147, 0x1155aa)
    const sampleMs = Math.round(performance.now() - sent)
    await press('Control+a')
    await page.keyboard.type('ffb945')
    await tap(204, 335)
    await expect('#FFB945 · 2 saved')
    await pixel(485, 147, 0xffb945)
    await shot('samples')
    // Raise the inactive client by touch. Its saved colour must travel
    // back to the mixer and repaint that other process's surface.
    await page.touchscreen.tap(...(await point(528, 201)))
    await expect('#1155AA · 2 saved')
    await pixel(88, 100, 0x1155aa)
    await shot('recall')
    const desktop = 0xdbe6dd
    await drag(164, 45, 88, 21)
    await pixel(88, 100, desktop)
    await pixel(176, 121, 0x1155aa)
    // Wait for JWM's position overlay to uncover the white GTK entry.
    await pixel(361, 224, 0xffffff)
    await shot('moved')
    // Expand the left edge of the moved mixer toward the desktop.
    await drag(119, 163, -54, 0)
    await pixel(88, 121, 0x1155aa)
    await pixel(436, 121, 0x1155aa)
    await pixel(361, 224, 0xffffff)
    await pixel(463, 121, 0xfaf9f5)
    await shot('resized')
    await press('Tab')
    assert(!(await canvas.evaluate((node) => document.activeElement === node)))
    const memory = await browserMemory(await browser.newBrowserCDPSession())
    const session = { readyMs, sampleMs, initialBytes, ranges, bytes, memory }
    await stop()
    await start()
    // The red slider changes a real GTK range. A native window close
    // must release the launcher, both GTK clients and the whole guest.
    await drag(117, 235, 240, 0)
    await expect('#FF7568 · 0 saved')
    await pixel(88, 100, 0xff7568)
    await Promise.all([page.workers()[0]!.waitForEvent('close'), tap(367, 45)])
    await status.filter({ hasText: 'Stopped' }).waitFor()
    assert.equal(page.workers().length, 0)
    corrupt = true
    await click('start')
    await status.filter({ hasText: /digest mismatch/ }).waitFor()
    assert.equal(page.workers().length, 0)
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ chromium: browser.version(), ...session }))
  } catch (error) {
    await shot('failure')
    console.error(
      await status.textContent(),
      await result.textContent(),
      errors,
    )
    throw error
  }
} finally {
  await browser?.close()
  await lab.close()
  rmSync(home, { recursive: true, force: true })
}
