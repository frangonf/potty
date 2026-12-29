// One disposable Chromium profile, a Potty page and an untrusted preview on
// two loopback origins. Linux, the API server and SQLite run in the Potty tab.
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { brotliDecompressSync } from 'node:zlib'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { chromium, type Frame, type Page } from 'playwright-core'
import { serveBranch } from '../packaging/branch-server.mjs'

// Check the actual package, including the bytes that a Brotli-capable
// browser decodes, against the build inventory outside both served sites.
const fastapi = process.argv[2] === '--fastapi'
const root = fastapi ? 'dist/branch-fastapi' : 'dist/branch'
const inventory = JSON.parse(readFileSync(join(root, 'inputs.json'), 'utf8'))
if (fastapi) {
  assert.equal(inventory.nodeClosure, null)
  const closure = readFileSync(join(root, 'python-closure.txt'), 'utf8')
  for (const name of ['python3.14-fastapi-', 'python3.14-uvicorn-', '-sqlite-'])
    assert.ok(closure.includes(name))
  const packages = JSON.parse(
    readFileSync(join(root, 'python-licenses.json'), 'utf8'),
  )
  assert.ok(packages.length >= 3)
  for (const entry of packages) {
    assert.ok(closure.includes(entry.name))
    assert.ok(entry.licenses.length > 0)
  }
}
for (const item of [inventory.image, inventory.server, ...inventory.assets]) {
  const name = join(root, 'host', item.file)
  const raw = readFileSync(name)
  assert.equal(raw.length, item.bytes)
  assert.equal(hash('sha256', raw), item.sha256)
  if (inventory.assets.includes(item)) {
    const encoded = readFileSync(name + '.br')
    assert.equal(encoded.length, item.brotliBytes)
    assert.deepEqual(brotliDecompressSync(encoded), raw)
  }
}
assert.equal(inventory.assets.length, 4)

let imageBytes = 0
const lab = await serveBranch(
  root,
  (path: string) =>
    new Transform({
      transform(chunk, _, done) {
        if (path === '/' + inventory.image.file) imageBytes += chunk.length
        done(null, chunk)
      },
    }),
)
const home = mkdtempSync(join(tmpdir(), 'potty-branch-'))
const errors: string[] = []
const results: Record<string, unknown> = {}
let browser
let potty: Page | undefined

const button = (name: string) =>
  potty!.getByRole('button', { name, exact: true })
const status = (hasText: string | RegExp) =>
  potty!.locator('#status').filter({ hasText }).waitFor()
async function waitForShutdown() {
  // The host can report a stop or boot failure before Chromium reports close.
  await Promise.all(
    potty!
      .workers()
      .map((worker) => worker.waitForEvent('close', { timeout: 7000 })),
  )
  assert.equal(potty!.workers().length, 0)
}
async function run(command: string, marker: RegExp) {
  await potty!.locator('#shell textarea').focus()
  await potty!.keyboard.type(command, { delay: 2 })
  await potty!.keyboard.press('Enter')
  const screen = potty!.locator('#shell pre').filter({ hasText: marker })
  await screen.waitFor({ state: 'attached' })
  return (await screen.textContent())!.match(marker)!
}
const log = (hasText: string) =>
  potty!.locator('#log pre').filter({ hasText }).waitFor({ state: 'attached' })
async function openPreview(name: string) {
  const [tab] = await Promise.all([
    potty!.waitForEvent('popup'),
    button(name).click(),
  ])
  return tab
}
const app = (tab: Page) => {
  const frame = tab.frames().find((f) => f.parentFrame())
  assert.ok(frame)
  return frame
}
async function notes(tab: Page, count: number, starting = false) {
  const page = tab.frameLocator('iframe')
  await page
    .locator('ul')
    .filter({ has: tab.locator(`li:nth-child(${count}):last-child`) })
    // Emulated ARM64 Python imports can take over 20 s under load.
    // The cold-start benchmark records the same 10 s target for both apps.
    .waitFor(fastapi && starting ? { timeout: 60000 } : {})
  if (count === 3)
    assert.deepEqual(await page.locator('ul li').allTextContents(), [
      'Check the north fence',
      'Refill the feeder',
      'Call Ana',
    ])
}
const call = (frame: Frame, path: string) =>
  frame.evaluate(async (url) => {
    const response = await fetch(url)
    return { status: response.status, text: await response.text() }
  }, path)

try {
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    ],
  })
  const context = await browser.newContext()
  context.setDefaultTimeout(20000)
  context.on('page', (page) =>
    page.on('pageerror', (e) => errors.push(e.message)),
  )
  context.on('request', (req) => {
    const { origin, protocol } = new URL(req.url())
    if (protocol === 'http:' && ![lab.host, lab.preview].includes(origin))
      errors.push('Unexpected request ' + req.url())
  })
  potty = await context.newPage()
  await potty.goto(lab.host)
  assert.equal(potty.workers().length, 0, 'opening the page runs nothing')
  assert.equal(imageBytes, 0, 'only Start may warm the guest image')
  await potty.evaluate(() => localStorage.setItem('secret', 'potty'))

  // The compiled page appears before the server is ready.
  let began = performance.now()
  const elapsed = () => Math.round(performance.now() - began)
  const tab = await openPreview('Start')
  const page = tab.frameLocator('iframe')
  await page.getByRole('heading', { name: 'Field notes' }).waitFor()
  results.pageMs = elapsed()
  assert.equal(await potty.locator('#status').textContent(), 'Starting…')
  await notes(tab, 3, true)
  results.firstDataMs = elapsed()
  results.imageBytes = imageBytes
  if (inventory.image.prefetchBytes) {
    assert.ok(
      imageBytes > 0 && imageBytes <= 32 * 1024 * 1024,
      'Profiled preview cold image budget',
    )
  }
  await status('Server ready')
  await log(fastapi ? 'Uvicorn running on' : 'Listening on 3000')
  await page
    .getByText(
      fastapi
        ? /FastAPI \d+.*Python \d+.* on linux aarch64/
        : /Node v\d+.* on linux arm64/,
    )
    .waitFor()
  if (fastapi) {
    const rejected = await app(tab).evaluate(async () => {
      const results = []
      for (const body of [
        'invalid',
        'null',
        '{"text":false}',
        '{"text":""}',
        JSON.stringify({ text: '\ud800' }),
        JSON.stringify({ text: 'x'.repeat(201) }),
      ]) {
        results.push(
          (await fetch('/api/notes', { method: 'POST', body })).status,
        )
      }
      return results
    })
    assert.deepEqual(rejected, [400, 400, 400, 400, 400, 400])
  } else {
    await context.addCookies([
      { url: lab.host, name: 'potty_host', value: 'fixture' },
      { url: lab.preview, name: 'potty_preview', value: 'fixture' },
      {
        url: lab.preview,
        name: 'potty_private',
        value: 'fixture',
        httpOnly: true,
      },
    ])
    // Ports don't partition cookies. Inspect the jar without sending a request.
    const other = new URL(lab.preview)
    other.port = new URL(lab.host).port
    assert.deepEqual(
      (await context.cookies(other.href)).map((cookie) => cookie.name).sort(),
      ['potty_preview', 'potty_private'],
    )
  }
  async function checkCookies(target: Page) {
    if (fastapi) return
    const result = await app(target).evaluate(async () => {
      const response = await fetch('/api/cookies', {
        credentials: 'include',
        headers: { 'X-Preview-Probe': 'fixture' },
      })
      if (!response.ok) throw Error('Cookie probe failed: ' + response.status)
      return {
        visible: document.cookie,
        setCookie: response.headers.has('Set-Cookie'),
        guest: await response.json(),
      }
    })
    assert.deepEqual(result, {
      visible: 'potty_preview=fixture',
      setCookie: false,
      guest: { probe: true, cookie: false, issued: 2 },
    })
    // Check every origin and path, including HttpOnly cookies hidden from JS.
    assert.deepEqual(
      (await context.cookies()).map((cookie) => cookie.name).sort(),
      ['potty_host', 'potty_preview', 'potty_private'],
    )
  }
  await checkCookies(tab)

  // Change the seed data, then return to it with working terminals each time.
  await page.getByLabel('Note').fill('Written in the preview')
  await page.getByRole('button', { name: 'Add' }).click()
  await notes(tab, 4)
  await log('Added a note')
  const resets = []
  const visibleResets: Record<string, number> = {}
  // A write queued behind 16 streams must never run on the restored database.
  await app(tab).evaluate(async () => {
    await Promise.all(
      Array.from({ length: 16 }, async () => {
        const response = await fetch('/api/ticks')
        void response.text().catch(() => {})
      }),
    )
  })
  await app(tab).evaluate(async () => {
    const shell = window.parent.navigator.serviceWorker
    const forwarded = Promise.withResolvers<void>()
    function observe({ data }: MessageEvent) {
      if (data.path !== '/api/notes' || data.method !== 'POST') return
      forwarded.resolve()
    }
    shell.addEventListener('message', observe)
    const timer = setTimeout(
      () => forwarded.reject(Error('Queued request was not forwarded')),
      5000,
    )
    try {
      const response = fetch('/api/notes', {
        method: 'POST',
        body: JSON.stringify({ text: 'Queued before reset' }),
      }).then(() => {
        throw Error('Queued request completed before forwarding')
      })
      await Promise.race([forwarded.promise, response])
    } finally {
      clearTimeout(timer)
      shell.removeEventListener('message', observe)
    }
  })
  // With the guest still busy, the preview must reject excess uploads itself.
  const overloaded = await app(tab).evaluate(async () => {
    const body = new Uint8Array(8 * 1024 * 1024)
    const uploads = Array.from({ length: 5 }, () =>
      fetch('/api/echo', { method: 'POST', body }).then(
        (response) => response.status,
      ),
    )
    return Promise.race(uploads)
  })
  assert.equal(overloaded, 503)
  for (const round of [1, 2, 3]) {
    // Restore SQLite while delaying the notification to the old frame.
    // The guest must already have revoked its request channel.
    const held =
      round === 2
        ? await potty.evaluateHandle(() => {
            const send = MessagePort.prototype.postMessage
            let notify: (() => void) | undefined
            MessagePort.prototype.postMessage = function (
              this: MessagePort,
              value: unknown,
            ) {
              if (value !== 'reload')
                return Reflect.apply(send, this, arguments)
              MessagePort.prototype.postMessage = send
              notify = () => Reflect.apply(send, this, arguments)
            }
            return () => {
              if (!notify) throw Error('Missing reset notification')
              notify()
            }
          })
        : undefined
    // Measure the visible seed separately from the guest restore timer.
    // The second round deliberately blocks the new frame.
    const start = performance.now()
    await button('Reset data').click()
    if (!held) {
      await notes(tab, 3)
      visibleResets[round === 1 ? 'loaded' : 'idle'] = Math.round(
        performance.now() - start,
      )
    }
    await status(/Guest restored in \d+ ms/)
    const text = await potty.locator('#status').textContent()
    resets.push(Number(text!.match(/\d+/)![0]))
    if (held) {
      try {
        assert.equal(
          await app(tab).evaluate(
            async () =>
              (
                await fetch('/api/notes', {
                  method: 'POST',
                  body: JSON.stringify({ text: 'Stale upload' }),
                })
              ).status,
          ),
          502,
        )
      } finally {
        await held.evaluate((notify) => notify())
        await held.dispose()
      }
      await notes(tab, 3)
    }
    await checkCookies(tab)
    await run(`echo round-$((${round}+10))`, RegExp('round-1' + round))
    await page.getByLabel('Note').fill('Round ' + round)
    await page.getByRole('button', { name: 'Add' }).click()
    await notes(tab, 4)
  }
  results.resetMs = resets
  results.resetToSeedMs = visibleResets

  // HTTP behavior through the bridge.
  let frame = app(tab)
  const redirected = await frame.evaluate(async () => {
    const response = await fetch('/api/old')
    return { url: response.url, body: await response.json() }
  })
  assert.equal(redirected.body.notes.length, 4)
  assert.equal(new URL(redirected.url).origin, lab.preview)
  assert.equal((await call(frame, '/api/missing')).status, 404)
  assert.equal(
    await frame.evaluate(
      async () =>
        (
          await fetch('/api/echo', {
            method: 'POST',
            body: new Uint8Array(8 * 1024 * 1024 + 1),
          })
        ).status,
    ),
    413,
  )
  assert.ok(
    await frame.evaluate(async () => {
      const sent = new Uint8Array(1024 * 1024).map((_, i) => (i * 31) % 251)
      const response = await fetch('/api/echo', { method: 'POST', body: sent })
      const received = new Uint8Array(await response.arrayBuffer())
      return (
        received.length === sent.length &&
        received.every((b, i) => b === sent[i])
      )
    }),
    'binary bodies survive both directions',
  )
  assert.equal(
    await frame.evaluate(async () => {
      const controller = new AbortController()
      const response = await fetch('/api/ticks', { signal: controller.signal })
      const { value } = await response.body!.getReader().read()
      controller.abort()
      return new TextDecoder().decode(value)
    }),
    'tick\n',
    'responses stream before they end',
  )
  await log('Ticks cancelled')
  results.latencyMs = await frame.evaluate(async () => {
    const times: number[] = []
    for (let i = 0; i < 200; i++) {
      const start = performance.now()
      await (await fetch('/api/notes')).text()
      times.push(performance.now() - start)
    }
    times.sort((a, b) => a - b)
    const at = (p: number) => Math.round(times[Math.floor(p * 200)]! * 10) / 10
    return { p50: at(0.5), p95: at(0.95), p99: at(0.99) }
  })
  const parallel = await frame.evaluate(async () =>
    Promise.all(
      Array.from(
        { length: 40 },
        async () => (await fetch('/api/notes')).status,
      ),
    ),
  )
  assert.deepEqual([...new Set(parallel)], [200])

  // A transient failure identifying a new document must refuse that
  // request but allow a retry in the same frame without a reload.
  await tab.addInitScript(() => {
    if (location.pathname !== '/retry-identity') return
    const post = ServiceWorker.prototype.postMessage
    ServiceWorker.prototype.postMessage = function (
      this: ServiceWorker,
      value: unknown,
    ) {
      if (value !== 'identify') return Reflect.apply(post, this, arguments)
      ServiceWorker.prototype.postMessage = post
      throw new DOMException('Worker unavailable', 'InvalidStateError')
    }
  })
  await frame.goto(lab.preview + '/retry-identity')
  await frame.getByRole('alert').waitFor()
  assert.equal((await call(frame, '/api/notes')).status, 200)

  // Client routes load from the static host. Backend paths never do.
  await frame.goto(lab.preview + '/deep/route')
  await notes(tab, 4)
  frame = app(tab)

  // Branch code runs in the frame. Try to leave its origin.
  const escape = await frame.evaluate(async (host) => {
    const attempt = async (work: () => unknown) => {
      try {
        return 'reached ' + String(await work())
      } catch (error) {
        return (error as Error).name
      }
    }
    return {
      opener: String(window.top!.opener),
      storage: localStorage.getItem('secret'),
      fetch: await attempt(() => fetch(host + '/app.tar.gz')),
      blind: await attempt(() =>
        fetch('http://example.test/', { mode: 'no-cors' }),
      ),
      worker: await attempt(() => navigator.serviceWorker.register('/app.js')),
      databases: (await indexedDB.databases()).length,
    }
  }, lab.host)
  assert.deepEqual(escape, {
    opener: 'null',
    storage: null,
    fetch: 'TypeError',
    blind: 'TypeError',
    worker: 'TypeError',
    databases: 0,
  })
  // A branch's own service worker would take over this origin.
  const script = await context.request.get(lab.preview + '/app.js', {
    headers: { 'Service-Worker': 'script' },
  })
  assert.equal(script.status(), 403)
  assert.match(
    await frame.evaluate(
      () => navigator.serviceWorker.controller?.scriptURL ?? '',
    ),
    /\/__potty\/sw\.js$/,
  )
  const direct = await context.request.get(lab.preview + '/api/notes')
  assert.equal(direct.status(), 404, 'the static host has no backend')
  const [, interfaces] = await run(
    'echo net-$(ls /sys/class/net | tr "\\n" ,)-end',
    /net-([\w,]*)-end/,
  )
  assert.equal(interfaces, 'lo,')
  const [, used, total] = await run(
    `awk '/MemTotal/{t=$2}/MemAvailable/{a=$2}END{print "mem="int((t-a)/1024)"/"int(t/1024)";"}' /proc/meminfo`,
    /mem=(\d+)\/(\d+);/,
  )
  results.guestMiB = `${used} of ${total}`

  // Browsers stop idle service workers. The next request must reconnect.
  const devtools = await context.newCDPSession(tab)
  await devtools.send('ServiceWorker.enable')
  await devtools.send('ServiceWorker.stopAllWorkers')
  assert.equal((await call(frame, '/api/notes')).status, 200)

  // A separate top-level client and its own nested frame must never
  // borrow the open preview's service, even after the guest is replaced.
  const stray = await context.newPage()
  await stray.goto(lab.preview)
  await stray.getByRole('alert').waitFor()
  await stray.evaluate(() => {
    const iframe = document.createElement('iframe')
    iframe.src = '/'
    document.body.append(iframe)
  })
  await stray.frameLocator('iframe').getByRole('alert').waitFor()
  const checkOtherClients = async () => {
    for (const client of [stray.mainFrame(), app(stray)]) {
      assert.equal(
        await client.evaluate(
          async () =>
            (
              await fetch('/api/notes', {
                method: 'POST',
                body: JSON.stringify({ text: 'Other tab' }),
              })
            ).status,
        ),
        502,
      )
    }
  }
  await checkOtherClients()
  const second = await openPreview('Open preview')
  await second.getByText('Preview not connected').waitFor()
  await second.close()
  assert.equal((await call(frame, '/api/notes')).status, 200)
  await potty.screenshot({ path: root + '-potty.png', fullPage: true })
  await tab.screenshot({ path: root + '-preview.png' })

  // Stopping ends the only worker, open requests included, and says so.
  const pending = call(frame, '/api/ticks').catch(() => 'interrupted')
  await tab.waitForTimeout(300)
  await button('Stop').click()
  await waitForShutdown()
  await tab.getByText('The Potty tab stopped this guest').waitFor()
  assert.equal(await pending, 'interrupted')
  assert.equal(frame.isDetached(), true)
  assert.equal((await call(tab.mainFrame(), '/api/notes')).status, 503)

  // Closing the Potty tab must not leave a preview waiting either.
  const orphan = await openPreview('Start')
  await notes(orphan, 3, true)
  await checkCookies(orphan)
  await checkOtherClients()
  await stray.close()
  await tab.bringToFront()
  assert.equal((await call(app(orphan), '/api/notes')).status, 200)
  await tab.close()
  await potty.close()
  await orphan.getByText('The Potty tab stopped this guest').waitFor()
  await orphan.close()
  potty = await context.newPage()
  await potty.goto(lab.host)

  // Stop before the shell is ready to receive its control port.
  const loading = Promise.withResolvers<void>()
  await context.route(
    '**/__potty/shell.js',
    async (route) => {
      await loading.promise
      await route.continue()
    },
    { times: 1 },
  )
  const starting = await openPreview('Start')
  const dismissed = starting.waitForEvent('close')
  await button('Stop').click()
  loading.resolve()
  await dismissed
  await waitForShutdown()

  // A second run starts from the seed, not from the first run's data.
  began = performance.now()
  const again = await openPreview('Start')
  await notes(again, 3, true)
  results.secondStartMs = elapsed()
  await status('Server ready')
  await button('Stop').click()
  await again.close()
  await waitForShutdown()

  // Nothing runs from a bundle that differs from the reviewed one.
  await context.route('**/app.tar.gz', (route) =>
    route.fulfill({ body: 'modified' }),
  )
  const refused = await openPreview('Start')
  await status('digest mismatch')
  await waitForShutdown()
  await refused.getByText('The Potty tab stopped this guest').waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Verified the branch preview, resets and origin isolation in Chromium',
    browser.version(),
  )
  console.log(JSON.stringify(results, null, 2))
} catch (error) {
  console.error(errors, results)
  for (const page of browser?.contexts()[0]?.pages() ?? [])
    console.error(
      page.url(),
      await page
        .locator('body')
        .innerText()
        .catch(() => ''),
    )
  throw error
} finally {
  await browser?.close()
  lab.close()
  rmSync(home, { recursive: true, force: true })
}
