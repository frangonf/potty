// Treat the archive as the only Potty dependency of an external project.
// No workspace package resolution or registry access in the consumer.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { delimiter, join, resolve, sep } from 'node:path'
import { chromium, type Browser } from 'playwright-core'

const guest = process.env.POTTY_GRAPHICS
if (!guest) throw Error('Set POTTY_GRAPHICS to the trusted SDL build.')
const project = realpathSync('.')
// TMPDIR may be inside the monorepo. Keep dependency resolution independent.
const root = realpathSync(mkdtempSync('/tmp/potty-sdk-graphics-'))
const dist = join(root, 'dist')
const env = {
  HOME: root,
  TMPDIR: root,
  LANG: 'C.UTF-8',
  PATH: process.env.PATH,
  npm_config_offline: 'true',
}

function prepare(graphics: string) {
  assert.ok(!root.startsWith(project + sep))
  for (const name of ['index.html', 'main.ts', 'worker.ts', 'build.mjs'])
    cpSync(join('examples/sdk-graphics', name), join(root, name))
  cpSync('LICENSE', join(root, 'LICENSE'))
  execFileSync(
    'pnpm',
    ['--filter', '@potty/session', 'pack', '--pack-destination', root],
    { env },
  )
  const archive = readdirSync(root).find((file) => file.endsWith('.tgz'))
  assert.ok(archive)
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'graphics-consumer',
      private: true,
      type: 'module',
      dependencies: { '@potty/session': 'file:./' + archive },
    }),
    { flag: 'wx' },
  )
  execFileSync(
    'pnpm',
    ['install', '--offline', '--ignore-scripts', '--no-frozen-lockfile'],
    { cwd: root, env },
  )
  const sdk = realpathSync(join(root, 'node_modules/@potty/session'))
  assert.ok(sdk.startsWith(root + sep))
  execFileSync(process.execPath, ['build.mjs', resolve(graphics)], {
    cwd: root,
    env: {
      ...env,
      PATH: join(project, 'node_modules/.bin') + delimiter + env.PATH,
    },
    stdio: 'inherit',
  })
  const meta = JSON.parse(readFileSync(join(root, 'inputs.json'), 'utf8'))
  let bundled = false
  for (const file of Object.keys(meta.inputs)) {
    const actual = realpathSync(join(root, file))
    assert.ok(actual.startsWith(root + sep), 'External consumer input ' + file)
    if (actual.startsWith(sdk + sep)) bundled = true
    else
      assert.ok(!file.includes('node_modules'), 'Unexpected dependency ' + file)
  }
  assert.ok(bundled)
  assert.deepEqual(Object.keys(meta.outputs['dist/main.js'].inputs), [
    'main.ts',
  ])
  assert.deepEqual(
    readFileSync(join(dist, 'studio')),
    readFileSync(join(graphics, 'studio')),
  )
  assert.deepEqual(
    readFileSync(join(dist, 'notices/Potty-LICENSE')),
    readFileSync('LICENSE'),
  )
  for (const name of readdirSync(join(graphics, 'notices')))
    assert.deepEqual(
      readFileSync(join(dist, 'notices', name)),
      readFileSync(join(graphics, 'notices', name)),
    )
  console.log(
    'Offline SDK archive installed, typechecked and bundled outside the workspace',
  )
}

async function exercise(browser: Browser) {
  const origin = 'https://graphics.invalid'
  const context = await browser.newContext({
    serviceWorkers: 'block',
    viewport: { width: 820, height: 660 },
    hasTouch: true,
  })
  context.setDefaultTimeout(30000)
  const errors: string[] = []
  const files = new Map([
    ['/', 'text/html'],
    ['/main.js', 'text/javascript'],
    ['/worker.js', 'text/javascript'],
    ['/studio', 'application/octet-stream'],
    ['/potty/unkernel.wasm', 'application/wasm'],
  ])
  let fault = ''
  const seen = new Set<string>()
  const release = Promise.withResolvers<void>()
  context.on('weberror', (e) => errors.push(e.error().message))
  await context.routeWebSocket('**/*', (socket) => {
    errors.push('Unexpected WebSocket')
    return socket.close()
  })
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    const contentType = files.get(url.pathname)
    if (
      !contentType ||
      url.origin !== origin ||
      url.search ||
      url.username ||
      url.password ||
      route.request().method() !== 'GET'
    ) {
      errors.push('Unexpected request ' + url.origin + url.pathname)
      return route.abort()
    }
    const path = url.pathname
    seen.add(path)
    if (fault === path)
      return route.fulfill({ contentType, body: 'wrong bytes' })
    if (fault === 'hold' && path === '/studio') {
      await release.promise
      return route.abort()
    }
    return route.fulfill({
      path: join(dist, path === '/' ? 'index.html' : path),
      contentType,
      headers: {
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; connect-src 'self'; base-uri 'none'",
      },
    })
  })
  const page = await context.newPage()
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const status = (text: string) =>
    page.getByRole('status').filter({ hasText: text }).waitFor()
  const pixel = (x: number, y: number, color: number) =>
    page.waitForFunction(
      ([x, y, color]: [number, number, number]) => {
        const surface = document.querySelector('canvas')!
        const ctx = document.createElement('canvas').getContext('2d')!
        ctx.drawImage(surface, x, y, 1, 1, 0, 0, 1, 1)
        const rgb = ctx.getImageData(0, 0, 1, 1).data
        return ((rgb[0]! << 16) | (rgb[1]! << 8) | rgb[2]!) === color
      },
      [x, y, color] as [number, number, number],
    )
  async function stop() {
    const [worker] = page.workers()
    assert.ok(worker)
    await Promise.all([worker.waitForEvent('close'), button('Stop').click()])
    await status('Stopped')
    assert.equal(page.workers().length, 0)
    assert.equal(await page.locator('canvas').count(), 0)
  }
  try {
    await page.goto(origin)
    assert.deepEqual([...seen].sort(), ['/', '/main.js'])
    assert.equal(page.workers().length, 0)
    for (const path of ['/studio', '/potty/unkernel.wasm']) {
      fault = path
      const closed = page
        .waitForEvent('worker')
        .then((worker) => worker.waitForEvent('close'))
      await button('Start Mosaic').click()
      await Promise.all([status('digest mismatch'), closed])
      assert.equal(page.workers().length, 0)
      assert.equal(await page.locator('canvas').count(), 0)
    }
    fault = 'hold'
    await Promise.all([
      page.waitForRequest(origin + '/studio'),
      button('Start Mosaic').click(),
    ])
    await stop()
    release.resolve()
    fault = ''
    await button('Start Mosaic').click()
    await status('Running')
    assert.equal(page.workers().length, 1)
    await pixel(90, 190, 0x151d27)
    await pixel(310, 130, 0xf6f4e3)
    const canvas = page.locator('canvas')
    await canvas.click({ position: { x: 90, y: 190 } })
    await pixel(90, 190, 0xff784f)
    await page.keyboard.press('2')
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('Space')
    await pixel(110, 190, 0x41dbbb)
    await page.setViewportSize({ width: 390, height: 844 })
    const box = await canvas.boundingBox()
    assert.ok(box && box.width <= 390)
    await page.touchscreen.tap(
      box.x + box.width * 0.14,
      box.y + box.height * 0.14,
    )
    await pixel(90, 50, 0x41dbbb)
    await stop()
    await button('Start Mosaic').click()
    await status('Running')
    await pixel(90, 190, 0x151d27)
    await stop()
    assert.deepEqual([...seen].sort(), [...files.keys()].sort())
    assert.deepEqual(errors, [])
    console.log(
      'Verified SDL3 pixels, evdev pointer, keyboard and touch, digest failures, boot cancellation, disposal and clean restart',
    )
  } finally {
    release.resolve()
    await context.close()
  }
}
let browser: Browser | undefined
try {
  prepare(guest)
  if (!process.argv.includes('--build-only')) {
    browser = await chromium.launch({
      executablePath: process.env.CHROME,
      env,
      args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND'],
    })
    await exercise(browser)
  }
} finally {
  await browser?.close()
  rmSync(root, { recursive: true, force: true })
}
