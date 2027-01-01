// Fresh site, packed external consumer, synthetic guest, clean local profiles.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'
import { chromium, type Browser, type Frame, type Page } from 'playwright-core'
import { buildReviewSite } from '../packaging/review-site.mjs'
import { serveReview } from '../packaging/review-server.mjs'
import { hotReload, liveReview } from './review-browsers-vite.ts'

const development = process.argv.includes('--vite')
const selected = process.argv.slice(2).filter((name) => name !== '--vite')
const engines = selected.length ? selected : ['firefox', 'webkit', 'chromium']
for (const engine of engines)
  assert(['firefox', 'webkit', 'chromium'].includes(engine))
const tools = process.env.POTTY_BROWSER_TOOLS?.trim().split(/\s+/)
if (tools) assert.equal(tools.length, 4, 'Use nix/review-browsers.nix')
const [fox, wk, mesa, driver] = tools ?? []
const playwright: typeof import('playwright-core') = await import(
  driver ? pathToFileURL(join(driver, 'index.mjs')).href : 'playwright-core'
)
const root = mkdtempSync(join(tmpdir(), 'potty-browsers-'))
const site = join(root, 'site')
const sdk = join(root, 'sdk')
const env = {
  HOME: root,
  TMPDIR: root,
  PATH: process.env.PATH,
  LANG: 'C.UTF-8',
  npm_config_offline: 'true',
}

function consumer() {
  const host = join(sdk, 'host')
  mkdirSync(host, { recursive: true })
  execFileSync(
    'pnpm',
    ['--filter', '@potty/session', 'pack', '--pack-destination', sdk],
    { env },
  )
  const archive = readdirSync(sdk).find((f) => f.endsWith('.tgz'))
  assert.ok(archive)
  const pkg = join(sdk, 'node_modules/@potty/session')
  mkdirSync(pkg, { recursive: true })
  execFileSync(
    'tar',
    ['-xzf', join(sdk, archive), '--strip-components=1', '-C', pkg],
    { env },
  )
  writeFileSync(join(sdk, 'package.json'), '{"private":true,"type":"module"}')
  writeFileSync(
    join(sdk, 'install.mjs'),
    `
    import { copyGuestAssets, copyPreviewAssets } from '@potty/session/assets'
    await copyGuestAssets('host/potty')
    await copyPreviewAssets('preview', { hostOrigin: 'https://owner.invalid' })
  `,
  )
  execFileSync(process.execPath, ['install.mjs'], { cwd: sdk, env })
  const base = join(site, 'host')
  const config = JSON.parse(readFileSync(join(base, 'config.json'), 'utf8'))
  const { review, preview } = config
  const node = development ? config.vite : config.node
  writeFileSync(
    join(host, 'config.json'),
    JSON.stringify({
      node,
      review,
      preview,
      mode: development ? 'development' : 'review',
    }),
  )
  copyFileSync(join(base, node.url), join(host, node.url))
  mkdirSync(join(host, 'reviews'))
  for (const ext of ['bin', 'json']) {
    const file = join('reviews', review + '.' + ext)
    copyFileSync(join(base, file), join(host, file))
  }
  writeFileSync(
    join(host, 'index.html'),
    '<!doctype html><meta charset=utf-8><nav></nav><output></output><main></main><pre id="terminal"></pre><script type=module src=/main.js></script>',
  )
  writeFileSync(
    join(sdk, 'main.ts'),
    readFileSync('examples/sdk-environment/main.ts', 'utf8') +
      String.raw`
    import { serviceRequest } from '@potty/session/preview'
    declare global { interface Window { borrow(request:Request):Promise<Response> } }
    window.borrow = request => current!.fetch(request)
    button('Shell', async () => {
      const session = await current!.openShell(event => {
        if (event.type === 'snapshot')
          document.querySelector('pre')!.textContent = event.snapshot.visibleLines.map(line => line.text).join('\n')
      })
      if (!session.send({type:'input',text:"printf 'terminal-%s\\n' ready\r"}))
        throw Error('Shell unavailable')
    })
    button('Upload', async () => {
      const url = 'http://localhost/api/echo'
      const init = {method:'POST', body:'Direct café 📎'}
      const request = serviceRequest(url, init)
      const result = await current!.fetch(request)
      if (await result.text() !== init.body || !request.bodyUsed) throw Error('Invalid response')
      if (await current!.fetch(request).then(() => true, () => false)) throw Error('Reused body')
      if (!('body' in Request.prototype) &&
          await current!.fetch(new Request(url, init)).then(() => true, () => false))
        throw Error('Opaque body accepted')
      status.textContent = 'Uploaded'
    })
    button('Borrow', () => { window.open('/borrow.html', '_blank') })
  `,
  )
  // A separate trusted bundle in another realm creates a Request consumed
  // by the opener. Neither shared class identity nor shared WeakMaps work.
  writeFileSync(
    join(host, 'borrow.html'),
    '<!doctype html><output></output><script type=module src=/borrow.js></script>',
  )
  writeFileSync(
    join(sdk, 'borrow.ts'),
    `
    import { serviceRequest } from '@potty/session/preview'
    const request = serviceRequest('http://localhost/api/echo', {method:'POST', body:new Blob(['Detached panel'])})
    const response = await (window.opener as Window).borrow(request)
    if (!request.bodyUsed) throw Error('Body never read')
    document.querySelector('output')!.textContent = await response.text()
  `,
  )
  const entries = ['main.ts', 'borrow.ts']
  execFileSync(
    resolve('node_modules/.bin/tsc'),
    [
      '--ignoreConfig',
      '--strict',
      '--target',
      'es2024',
      '--module',
      'nodenext',
      '--noEmit',
      ...entries,
    ],
    { cwd: sdk, env, stdio: 'inherit' },
  )
  buildSync({
    absWorkingDir: sdk,
    entryPoints: entries,
    outdir: 'host',
    bundle: true,
    format: 'esm',
  })
}

async function launch(engine: string) {
  const home = mkdtempSync(join(root, engine + '-'))
  const profile = {
    ...env,
    HOME: home,
    TMPDIR: home,
    XDG_CONFIG_HOME: home,
    XDG_CACHE_HOME: home,
    XDG_DATA_HOME: home,
    XDG_RUNTIME_DIR: home,
    GTK_USE_PORTAL: '0',
    GSETTINGS_BACKEND: 'memory',
    MOZ_HEADLESS: '1',
    NO_AT_BRIDGE: '1',
    http_proxy: 'http://127.0.0.1:1',
    https_proxy: 'http://127.0.0.1:1',
    no_proxy: '127.0.0.1,localhost,.localhost',
  }
  if (engine === 'firefox')
    return playwright.firefox.launch({
      env: profile,
      executablePath: fox && join(fox, 'firefox/firefox'),
      firefoxUserPrefs: {
        'network.trr.mode': 5,
        'network.dns.disablePrefetch': true,
        'network.proxy.type': 1,
        'network.proxy.http': '127.0.0.1',
        'network.proxy.http_port': 1,
        'network.proxy.ssl': '127.0.0.1',
        'network.proxy.ssl_port': 1,
        'network.proxy.no_proxies_on': 'localhost,127.0.0.1,.localhost',
      },
    })
  if (engine === 'webkit')
    return playwright.webkit.launch({
      executablePath: wk && join(wk, 'pw_run.sh'),
      env: {
        ...profile,
        ...(mesa
          ? {
              __EGL_VENDOR_LIBRARY_DIRS: join(mesa, 'share/glvnd/egl_vendor.d'),
              LIBGL_DRIVERS_PATH: join(mesa, 'lib/dri'),
              EGL_PLATFORM: 'surfaceless',
              MESA_LOADER_DRIVER_OVERRIDE: 'swrast',
              LP_NUM_THREADS: '2',
              LIBGL_ALWAYS_SOFTWARE: '1',
            }
          : {}),
      },
    })
  // Match the headless shell installed by the workspace's locked CLI,
  // even when Nix supplies a different driver for Firefox and WebKit.
  return chromium.launch({
    executablePath: process.env.CHROME,
    env: profile,
    args: [
      '--disable-background-networking',
      '--no-proxy-server',
      '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    ],
  })
}

async function upload(frame: Frame) {
  const result = await frame.evaluate(async () => {
    const method = 'POST'
    const url = '/api/echo?fixture=1'
    const stream = 'body' in Request.prototype
    const size = stream ? 65536 : 8 * 1024 * 1024
    const body = new Uint8Array(size)
    body[0] = 3
    body[size - 1] = 7
    const pending = fetch(url, {
      method,
      body,
      signal: AbortSignal.timeout(30000),
    })
    body.fill(1)
    const response = await pending
    const data = new Uint8Array(await response.arrayBuffer())
    const xhr = await new Promise<string>((resolve) => {
      const req = new XMLHttpRequest()
      req.open(method, url)
      req.timeout = 10000
      req.onloadend = () => resolve(req.status + ':' + req.responseText)
      req.send('XHR')
    })
    const opaque = await fetch(
      new Request(url, { method, body: 'request' }),
    ).then(
      (r) => r.text(),
      () => null,
    )
    const extra = stream
      ? false
      : await fetch(url, { method, body: new Uint8Array(size + 1) }).then(
          () => true,
          () => false,
        )
    const aborted = await fetch(url, {
      method,
      body: 'ignored',
      signal: AbortSignal.abort(),
    }).then(
      () => false,
      () => true,
    )
    return {
      stream,
      status: response.status,
      size,
      bytes: data.length,
      first: data[0],
      last: data.at(-1),
      xhr,
      opaque,
      extra,
      aborted,
    }
  })
  assert.equal(result.status, 200)
  assert.equal(result.bytes, result.size)
  assert.equal(result.first, 3)
  assert.equal(result.last, 7)
  assert.equal(result.aborted, true)
  assert.equal(result.extra, false)
  assert.equal(result.opaque, result.stream ? 'request' : null)
  assert.match(
    result.xhr,
    result.stream ? /^200:XHR$/ : /^501:Use same-origin fetch/,
  )
  return result.stream ? 'native' : 'bounded handoff'
}

// Revisit a bootstrap on its original top-level storage partition. Without
// an owner handshake this document never registers its own service worker.
async function released(page: Page, origin: string) {
  const target = origin + '/__potty/index.html'
  const probe = await page.evaluateHandle((url) => {
    const f = document.createElement('iframe')
    f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms')
    f.src = url
    document.body.append(f)
    return f
  }, target)
  try {
    const frame = await probe.asElement()!.contentFrame()
    assert(frame)
    await frame.waitForURL(target, { timeout: 5000 })
    await frame.waitForFunction(
      async () =>
        !(await navigator.serviceWorker.getRegistrations()).length &&
        !navigator.serviceWorker.controller,
      undefined,
      { timeout: 5000 },
    )
  } finally {
    await probe.evaluate((f) => f.remove())
    await probe.dispose()
  }
}

async function check(browser: Browser, fixture: string) {
  const independent = fixture === sdk
  const lab = await serveReview(fixture)
  const ctx = await browser.newContext({
    viewport: { width: 1366, height: 920 },
  })
  try {
    ctx.setDefaultTimeout(15000)
    const errors: string[] = []
    const port = new URL(lab.origin).port
    await ctx.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (
        url.origin === lab.origin ||
        (url.protocol === 'http:' &&
          /^[a-f0-9-]{36}\.localhost$/.test(url.hostname) &&
          url.port === port)
      )
        return route.continue()
      errors.push('Unexpected request outside fixture')
      return route.abort()
    })
    ctx.on('weberror', (e) => errors.push(String(e.error())))
    const page = await ctx.newPage()
    const click = (name: string) =>
      page.getByRole('button', { name, exact: true }).click()
    const display = page
      .frameLocator('main iframe')
      .first()
      .frameLocator('iframe')
      .first()
    const ready = () =>
      display.getByText('Call Ana').waitFor({ timeout: 80000 })
    const inner = () => {
      const frame = page
        .frames()
        .find((f) => f.parentFrame()?.parentFrame() === page.mainFrame())
      assert(frame)
      return frame
    }
    await page.goto(lab.origin)
    if (development && !independent) await click('Live edits')
    await click(independent ? 'Run' : 'Start review')
    await ready()
    const initial = inner()
    const transport = await upload(initial)
    if (independent) {
      await click('Shell')
      await page
        .locator('#terminal')
        .filter({ hasText: 'terminal-ready' })
        .waitFor()
      await click('Upload')
      await page.getByText('Uploaded', { exact: true }).waitFor()
      const [child] = await Promise.all([
        page.waitForEvent('popup'),
        click('Borrow'),
      ])
      await child.getByText('Detached panel', { exact: true }).waitFor()
      await child.close()
    } else {
      await page.locator('.shell textarea').focus()
      await page.keyboard.insertText("printf 'terminal-%s\\n' ready")
      await page.keyboard.press('Enter')
      await page
        .getByLabel('Terminal screen', { exact: true })
        .filter({ hasText: 'terminal-ready' })
        .waitFor({ state: 'attached' })
    }
    if (development) await hotReload(page, initial, independent)
    const input = display.getByLabel('Note')
    const entry = display.getByText('Audit entry')
    await input.fill('Audit entry')
    await display.getByRole('button', { name: 'Add', exact: true }).click()
    await entry.waitFor()
    await input.fill('Unsaved')
    await Promise.all([
      page.waitForEvent('framedetached', (f) => f === initial),
      click(independent ? 'Refresh' : 'Refresh preview'),
    ])
    await entry.waitFor()
    assert.equal(await input.inputValue(), '')
    if (development)
      await display.getByRole('heading', { name: 'From shell' }).waitFor()
    const refreshed = inner()
    const origin = new URL(refreshed.url()).origin
    await Promise.all([
      page.waitForEvent('framedetached', (f) => f === refreshed),
      (async () => {
        await click('Reset')
        if (!independent) await click('Reset environment')
      })(),
    ])
    await ready()
    assert.equal(await entry.count(), 0)
    assert.equal(await display.locator('li').count(), 3)
    if (development)
      await display.getByRole('heading', { name: 'Field notes' }).waitFor()
    const resetOrigin = new URL(inner().url()).origin
    assert.notEqual(origin, resetOrigin)
    await click('Stop')
    if (!independent) await click('Stop review')
    await page
      .getByText(independent ? 'disposed' : 'Start review', { exact: true })
      .waitFor({ timeout: 5000 })
    const limit = Date.now() + 5000
    while (
      (page.workers().length || page.frames().length !== 1) &&
      Date.now() < limit
    )
      await delay(50)
    assert.equal(page.workers().length, 0)
    assert.equal(page.frames().length, 1)
    for (const value of [origin, resetOrigin]) await released(page, value)
    assert.deepEqual(errors, [])
    console.log(
      independent ? 'Packed consumer' : 'Review app',
      transport,
      'passed',
    )
  } finally {
    await ctx.close()
    await lab.close()
  }
}

try {
  await buildReviewSite(site, { demo: true, vite: development })
  if (development) await liveReview(site, join(root, 'input'))
  consumer()
  for (const engine of engines) {
    const browser = await launch(engine)
    try {
      console.log(engine, browser.version())
      await check(browser, site)
      await check(browser, sdk)
    } finally {
      await browser.close()
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
