// Exercise the real Linux evdev and framebuffer devices from an isolated profile.
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { serveGraphics } from '../packaging/graphics-server.mjs'
import { browserMemory } from './browser-memory.ts'
import { outputDirectory } from './fixture.mjs'

const directory = process.argv[2] ?? 'dist/graphics'
const reports = process.argv[2]
  ? join(directory, 'shots')
  : join(outputDirectory(), 'graphics')
const lab = await serveGraphics(directory)
const home = mkdtempSync(join(tmpdir(), 'potty-graphics-'))
const errors: string[] = []
let browser
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  })
  const context = await browser.newContext({
    hasTouch: true,
    serviceWorkers: 'block',
  })
  context.setDefaultTimeout(30000)
  context.on('weberror', (event) => errors.push(String(event.error())))
  let corrupt = false,
    gtkReads = 0,
    qtBytes = 0,
    qtRanges = 0
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin === lab.origin) {
      if (url.pathname === '/gtk.erofs') gtkReads++
      if (corrupt && ['/studio', '/Calculator.qml'].includes(url.pathname))
        return route.fulfill({ body: 'corrupt' })
      return route.continue()
    }
    errors.push('Unexpected request')
    return route.abort()
  })
  const page = await context.newPage()
  const capture = async (name: string) => {
    mkdirSync(reports, { recursive: true })
    await page.screenshot({
      path: join(reports, name + '.png'),
      fullPage: true,
    })
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      'Graphics lab fits viewport',
    )
  }
  page.on('response', (response) => {
    if (new URL(response.url()).pathname === '/qt.erofs') {
      const length = Number(response.headers()['content-length'])
      if (response.status() !== 206 || !length || length > 512 * 1024)
        errors.push('Unbounded Qt disk response')
      qtBytes += length
      qtRanges++
    }
  })
  const button = (name: string, owner = page) =>
    owner.getByRole('button', { name, exact: true })
  const screen = (owner: Page) => owner.locator('canvas')
  const ready = () =>
    page.locator('#status').filter({ hasText: 'Running' }).waitFor()
  const paint = async (owner: Page, u: number, v: number, touch = false) => {
    const box = await screen(owner).boundingBox()
    assert.ok(box)
    const x = box.x + u * box.width,
      y = box.y + v * box.height
    if (touch) await owner.touchscreen.tap(x, y)
    else await owner.mouse.click(x, y)
  }
  const pixel = async (owner: Page, x: number, y: number, color: number) => {
    await owner.waitForFunction(
      ([x, y, color]: [number, number, number]) => {
        const canvas = document.querySelector('canvas')!
        const rgb = canvas
          .getContext('2d')!
          .getImageData(
            Math.floor(x * canvas.width),
            Math.floor(y * canvas.height),
            1,
            1,
          ).data
        return ((rgb[0]! << 16) | (rgb[1]! << 8) | rgb[2]!) === color
      },
      [x, y, color] as [number, number, number],
    )
  }
  const stop = async () => {
    const workers = page.workers()
    assert.equal(workers.length, 1)
    await Promise.all([
      workers[0]!.waitForEvent('close'),
      button('Stop').click(),
    ])
    assert.equal(page.workers().length, 0)
    await page.locator('#status').filter({ hasText: 'Stopped' }).waitFor()
  }
  await page.goto(lab.origin)
  assert.equal(page.workers().length, 0)
  const hasGtk = existsSync(join(directory, 'gtk.erofs'))
  assert.equal(
    await page.locator('#app option[value="palette"]').count(),
    hasGtk ? 1 : 0,
  )
  assert.equal(
    (await context.request.get(lab.origin + '/input.ts')).status(),
    404,
  )
  const start = performance.now()
  await button('Start').click()
  await ready()
  const bootMs = Math.round(performance.now() - start)
  await pixel(page, 0.14, 0.527, 0x151d27)
  const click = performance.now()
  await paint(page, 0.14, 0.527)
  await pixel(page, 0.14, 0.527, 0xff784f)
  const clickMs = Math.round(performance.now() - click)
  await page.keyboard.press('2')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Space')
  await pixel(page, 0.17, 0.527, 0x41dbbb)
  await page.setViewportSize({ width: 380, height: 780 })
  await paint(page, 0.6, 0.3, true)
  await pixel(page, 0.6, 0.3, 0x41dbbb)
  await page.setViewportSize({ width: 1280, height: 960 })
  await page.selectOption('#resolution', '800')
  await page.locator('canvas[width="800"][height="450"]').waitFor()
  await pixel(page, 0.6, 0.3, 0x41dbbb)
  await capture('mosaic')
  await button('Full screen').click()
  await page.waitForFunction(() => !!document.fullscreenElement)
  await page.evaluate(() => document.exitFullscreen())
  const [tab] = await Promise.all([
    page.waitForEvent('popup'),
    button('Open in tab').click(),
  ])
  await pixel(tab, 0.14, 0.527, 0xff784f)
  await paint(tab, 0.765, 0.583)
  await pixel(tab, 0.765, 0.583, 0x41dbbb)
  await tab.close()
  await pixel(page, 0.765, 0.583, 0x41dbbb)
  await screen(page).focus()
  await page.keyboard.press('c')
  await pixel(page, 0.765, 0.583, 0x151d27)
  await stop()
  await page.selectOption('#app', 'scope')
  await button('Start').click()
  await ready()
  const cdp = await browser.newBrowserCDPSession()
  async function rendererCpu() {
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
    return processInfo
      .filter((p) => p.type.toLowerCase() === 'renderer')
      .reduce((n, p) => n + p.cpuTime, 0)
  }
  const cpu = await rendererCpu(),
    began = performance.now()
  await page.waitForFunction(
    () => Number(document.querySelector('canvas')?.dataset.frames) >= 61,
  )
  const elapsedMs = Math.round(performance.now() - began)
  const rendererCpuMs = Math.round(1000 * ((await rendererCpu()) - cpu))
  const chromiumKiB = await browserMemory(cdp)
  const stats = await page.locator('#stats').innerText()
  await capture('scope')
  const [scope] = await Promise.all([
    page.waitForEvent('popup'),
    button('Open in tab').click(),
  ])
  await scope.waitForFunction(
    () => Number(document.querySelector('canvas')?.dataset.frames) >= 66,
  )
  // The trusted handler moves the canvas and closes its own page before
  // Playwright is always able to receive the mouse-up acknowledgement.
  await Promise.all([
    scope.waitForEvent('close', { timeout: 5000 }),
    button('Return to lab', scope)
      .click()
      .catch((error: unknown) => {
        if (!(
          error instanceof Error &&
          error.message.startsWith(
            'locator.click: Target page, context or browser has been closed',
          )
        ))
          throw error
      }),
  ])
  await button('Open in tab').waitFor({ state: 'visible' })
  await page.waitForFunction(
    () => Number(document.querySelector('canvas')?.dataset.frames) >= 71,
  )
  await screen(page).focus()
  await page.keyboard.press('Space')
  await pixel(page, 0.025, 0.044, 0xff784f)
  await paint(page, 0.75, 0.75)
  await stop()
  assert.equal(qtBytes, 0)
  let calculator
  if (existsSync(join(directory, 'qt.erofs'))) {
    assert.equal(
      (await context.request.get(lab.origin + '/qt.erofs')).status(),
      416,
    )
    assert.equal(
      (
        await context.request.get(lab.origin + '/qt.erofs', {
          headers: { Range: 'bytes=0-524288' },
        })
      ).status(),
      416,
    )
    assert.equal(
      (await context.request.get(lab.origin + '/qt-closure.txt')).status(),
      404,
    )
    await page.selectOption('#app', 'calculator')
    const boot = performance.now()
    await button('Start').click()
    const result = (value: string, timeout = 5000, owner = page) =>
      owner.waitForFunction(
        (expected) =>
          document.querySelector('#result')?.textContent === expected,
        value,
        { timeout },
      )
    await result('0', 90000)
    await ready()
    await pixel(page, 0.96, 0.96, 0x41dbbb)
    const readyMs = Math.round(performance.now() - boot)
    assert.ok(qtBytes > 0)
    if (qtBytes >= 64 * 1024 * 1024)
      throw Error('Qt fetched too much of its disk')
    await screen(page).focus()
    for (const key of ['6', 'Shift+Digit8', '7', 'Enter'])
      await page.keyboard.press(key)
    await result('42')
    await capture('calculator')
    assert.ok(await page.locator('#resolution').isDisabled())
    await page.setViewportSize({ width: 380, height: 780 })
    await paint(page, 0.475, 0.1, true)
    await result('0')
    await paint(page, 0.475, 0.7, true)
    await result('1')
    await paint(page, 0.925, 0.7, true)
    await paint(page, 0.625, 0.7, true)
    await result('2')
    await paint(page, 0.925, 0.9, true)
    await result('3')
    await capture('touch')
    await page.setViewportSize({ width: 1280, height: 960 })
    await screen(page).focus()
    for (const key of ['/', '0', 'Enter']) await page.keyboard.press(key)
    await result('Error')
    await paint(page, 0.475, 0.1)
    await result('0')
    for (const key of [
      '3',
      '.',
      '5',
      'Backspace',
      '4',
      'Shift+Equal',
      '2',
      'Enter',
    ])
      await page.keyboard.press(key)
    await result('5.4')
    const [guest] = await Promise.all([
      page.waitForEvent('popup'),
      button('Open in tab').click(),
    ])
    await result('5.4', 5000, guest)
    await screen(guest).focus()
    for (const key of ['-', '4', 'Enter']) await guest.keyboard.press(key)
    await result('1.4', 5000, guest)
    await guest.close()
    await result('1.4')
    const click = performance.now()
    await paint(page, 0.475, 0.1)
    await result('0')
    const clickMs = Math.round(performance.now() - click)
    calculator = {
      readyMs,
      clickMs,
      qtBytes,
      qtRanges,
      chromiumKiB: await browserMemory(cdp),
    }
    await stop()
    const before = qtBytes
    corrupt = true
    await button('Start').click()
    await page
      .locator('#status')
      .filter({ hasText: 'digest mismatch' })
      .waitFor()
    assert.equal(qtBytes, before)
    assert.equal(page.workers().length, 0)
    corrupt = false
    await page.selectOption('#app', 'scope')
  } else {
    assert.equal(await page.locator('#app option').count(), hasGtk ? 3 : 2)
    assert.equal(
      (await context.request.get(lab.origin + '/qt.erofs')).status(),
      404,
    )
    assert.equal(
      (await context.request.get(lab.origin + '/Calculator.qml')).status(),
      404,
    )
  }
  // Cancellation during initialization must never resurrect the worker.
  await Promise.all([page.waitForEvent('worker'), button('Start').click()])
  await stop()
  corrupt = true
  await button('Start').click()
  await page.locator('#status').filter({ hasText: 'digest mismatch' }).waitFor()
  assert.equal(await screen(page).isVisible(), false)
  assert.equal(page.workers().length, 0)
  assert.equal(gtkReads, 0, 'Unrelated apps must never fetch the GTK disk')
  assert.deepEqual(errors, [])
  console.log(
    JSON.stringify({
      chromium: browser.version(),
      bootMs,
      clickMs,
      stats,
      elapsedMs,
      rendererCpuMs,
      chromiumKiB,
      calculator,
    }),
  )
} finally {
  await browser?.close()
  await lab.close()
  rmSync(home, { recursive: true, force: true })
}
