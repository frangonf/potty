// Only the trusted tabs know peer IDs. Their isolated preview tabs keep the
// existing service worker, body limits and origin policy.
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type FrameLocator, type Page } from 'playwright-core'
import { servePairedBranch } from '../packaging/branch-pair.mjs'

const lab = await servePairedBranch()
const home = mkdtempSync(join(tmpdir(), 'potty-paired-'))
const errors: string[] = []
let browser

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
async function endpoint(page: Page) {
  await button(page, 'Start').click()
  await page
    .locator('#status')
    .filter({ hasText: 'Waiting for a peer' })
    .waitFor()
  const id = await page.getByLabel('Your ID').inputValue()
  assert.match(id, /^[0-9a-f]{64}$/)
  assert.ok(await button(page, 'Open preview').isDisabled())
  return id
}
async function pair(page: Page, id: string, match = /Peer (allowed|selected)/) {
  await page.getByLabel('Peer ID', { exact: true }).fill(id)
  await button(page, 'Pair').click()
  await page.locator('#status').filter({ hasText: match }).waitFor()
}
async function stop(page: Page) {
  const [worker] = page.workers()
  assert.ok(worker)
  await Promise.all([
    worker.waitForEvent('close', { timeout: 5000 }),
    button(page, 'Stop').click(),
  ])
  assert.equal(await page.getByLabel('Your ID').inputValue(), '')
}
async function open(page: Page) {
  const [tab] = await Promise.all([
    page.waitForEvent('popup'),
    button(page, 'Open preview').click(),
  ])
  return tab
}
async function disconnected(tab: Page) {
  await tab.getByRole('heading', { name: 'Preview not connected' }).waitFor()
  assert.equal(
    await tab.getByRole('status').innerText(),
    'Receiver disconnected. The publisher may still be running. Restart both tabs and pair their new IDs to reconnect.',
  )
}

async function liveStream(app: FrameLocator) {
  const reader = await app
    .locator('body')
    .evaluateHandle(async () => (await fetch('/api/ticks')).body!.getReader())
  const first = await reader.evaluate(async (stream) => {
    let text = ''
    while (!text.includes('\n')) {
      const { done, value } = await stream.read()
      if (done) break
      text += new TextDecoder().decode(value)
    }
    return text.split('\n')[0]
  })
  assert.equal(first, 'tick')
  return reader
}
async function revoke(app: FrameLocator, close: () => Promise<void>) {
  const active = await Promise.all([liveStream(app), liveStream(app)])
  const interrupted = Promise.all(
    active.map((stream) =>
      stream.evaluate(async (reader) => {
        try {
          while (!(await reader.read()).done) {}
          return false
        } catch {
          return true
        }
      }),
    ),
  )
  const start = performance.now()
  await close()
  assert.deepEqual(
    await Promise.race([interrupted, delay(10000, [], { ref: false })]),
    [true, true],
  )
  return Math.round(performance.now() - start)
}

try {
  const root = 'dist/branch-pair'
  const { pairing } = JSON.parse(
    readFileSync(join(root, 'inputs.json'), 'utf8'),
  )
  assert.deepEqual(
    pairing.map((item: { file: string }) => item.file),
    [
      'iroh.css',
      'potty/iroh.js',
      'potty/iroh_bg.wasm',
      'potty/iroh-crates.txt',
      'index.html',
      'branch-pair.mjs',
      'branch-pair-worker.mjs',
    ],
  )
  for (const { file, bytes, sha256 } of pairing) {
    const raw = readFileSync(join(root, 'host', file))
    assert.equal(raw.length, bytes)
    assert.equal(hash('sha256', raw), sha256)
  }
  const chrome = (browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    ],
  }))
  async function start(mode: 'publish' | 'dial', test?: 'port' | 'idle') {
    const context = await chrome.newContext()
    context.setDefaultTimeout(25000)
    context.on('weberror', () => errors.push('browser error'))
    context.on('request', (req) => {
      const url = new URL(req.url())
      if (
        ![lab.host, lab.preview].includes(url.origin) &&
        req.url() !== lab.relay + '/ping'
      )
        errors.push('unexpected origin')
      if (
        mode === 'dial' &&
        url.origin === lab.host &&
        /\.erofs$|app\.tar\.gz$|unkernel\.wasm$/.test(url.pathname)
      )
        errors.push('receiver downloaded a guest')
    })
    if (test === 'port') {
      // This receiver uses the real WASM endpoint with the wrong ALPN.
      // Keep that choice out of the lab's UI and production worker.
      await context.route('**/potty/iroh.js', (route) =>
        route.fulfill({
          contentType: 'text/javascript',
          body: `
            import init, { start as connect } from './iroh.js?original'
            export default init
            export const startPreview = (relay) => connect(relay, 3001, false)
          `,
        }),
      )
    } else if (test === 'idle') {
      // An application can stay silent beyond the QUIC loss timeout.
      // Hold the first real socket open before handing it to fetchOver.
      await context.route('**/potty/iroh.js', (route) =>
        route.fulfill({
          contentType: 'text/javascript',
          body: `
            import init, { startPreview as connect } from './iroh.js?original'
            export default init
            export async function startPreview(...args) {
              const peer = await connect(...args)
              const dial = peer.dial.bind(peer)
              peer.dial = async () => {
                peer.dial = dial
                const socket = await dial()
                await new Promise(done => setTimeout(done, 8000))
                return socket
              }
              return peer
            }
          `,
        }),
      )
    }
    const page = await context.newPage()
    await page.goto(lab.host)
    assert.equal(page.workers().length, 0)
    await page.getByLabel('Role').selectOption(mode)
    const began = performance.now()
    const id = await endpoint(page)
    return { page, id, startMs: Math.round(performance.now() - began) }
  }
  const mismatched = await start('publish')
  const wrongPort = await start('dial', 'port')
  await pair(mismatched.page, wrongPort.id)
  await pair(wrongPort.page, mismatched.id)
  const refused = await open(wrongPort.page)
  await refused.frameLocator('iframe').getByRole('alert').waitFor()
  assert.equal(await mismatched.page.locator('#connections').innerText(), '0')
  await stop(wrongPort.page)
  await stop(mismatched.page)

  const publisher = await start('publish')
  assert.notEqual(publisher.id, mismatched.id)
  const viewer = await start('dial')
  const unauthorized = await start('dial')
  await pair(publisher.page, publisher.id, /different/)
  await pair(unauthorized.page, publisher.id)
  const denied = await open(unauthorized.page)
  await denied.frameLocator('iframe').getByRole('alert').waitFor()
  assert.equal(await publisher.page.locator('#connections').innerText(), '0')
  await pair(publisher.page, viewer.id)
  const otherFrame = denied.frames().find((frame) => frame.parentFrame())!
  assert.equal(
    await otherFrame.evaluate(async () => (await fetch('/api/notes')).status),
    502,
  )
  assert.equal(await publisher.page.locator('#connections').innerText(), '0')
  await stop(unauthorized.page)
  await disconnected(denied)
  await pair(viewer.page, publisher.id)
  await viewer.page.evaluate(() => localStorage.setItem('private', 'host'))
  const began = performance.now()
  const preview = await open(viewer.page)
  const app = preview.frameLocator('iframe')
  await app.getByRole('heading', { name: 'Field notes' }).waitFor()
  const visibleMs = Math.round(performance.now() - began)
  await app.locator('li:nth-child(3):last-child').waitFor()
  const firstDataMs = Math.round(performance.now() - began)
  await app.getByText(/Node v.* on linux arm64/).waitFor()
  // Keep a second same-origin client open through a change of peer.
  const other = await viewer.page.context().newPage()
  await other.goto(lab.preview)
  await other.getByRole('alert').waitFor()
  const denyOtherTab = async () => {
    const status = await other.evaluate(
      async () =>
        (
          await fetch('/api/notes', {
            method: 'POST',
            body: JSON.stringify({ text: 'Unrelated tab' }),
          })
        ).status,
    )
    assert.equal(status, 502)
  }
  await denyOtherTab()
  assert.equal(await publisher.page.locator('#connections').innerText(), '1')
  await app.getByLabel('Note').fill('Paired note')
  await app.getByRole('button', { name: 'Add' }).click()
  await app.locator('li:nth-child(4):last-child').waitFor()
  const frame = preview.frames().find((frame) => frame.parentFrame())!
  const paintMs = await frame.evaluate(() => {
    const paint = performance.getEntriesByName('first-contentful-paint')[0]
    return paint ? Math.round(paint.startTime) : null
  })
  assert.equal(
    await frame.evaluate(async () => {
      const data = new Uint8Array(1024 * 1024).map((_, i) => i % 251)
      const response = await fetch('/api/echo', { method: 'POST', body: data })
      const echo = new Uint8Array(await response.arrayBuffer())
      return data.length === echo.length && echo.every((v, i) => v === data[i])
    }),
    true,
  )
  const results = await frame.evaluate(async (host) => {
    const escape = await fetch(host + '/app.tar.gz').then(
      () => true,
      () => false,
    )
    const redirected = await fetch('/api/old')
    const notes = (await redirected.json()).notes.length
    const parallel = await Promise.all(
      Array.from({ length: 8 }, async () => {
        const response = await fetch('/api/notes')
        return (await response.json()).notes.length
      }),
    )
    const latency = []
    for (let i = 0; i < 50; i++) {
      const start = performance.now()
      await (await fetch('/api/notes')).json()
      latency.push(Math.round(performance.now() - start))
    }
    latency.sort((a, b) => a - b)
    return {
      escape,
      isolated: !window.top!.opener && !localStorage.getItem('private'),
      sameOrigin: new URL(redirected.url).origin === location.origin,
      notes,
      parallel,
      p95: latency[47],
    }
  }, lab.host)
  assert.ok(!results.escape && results.isolated && results.sameOrigin)
  assert.equal(results.notes, 4)
  assert.deepEqual([...new Set(results.parallel)], [4])

  // Stop the publisher during a stream. The receiver must not reconnect
  // automatically or route a new request to another backend.
  const revokeMs = await revoke(app, () => stop(publisher.page))
  assert.equal(
    await frame.evaluate(async () => (await fetch('/api/notes')).status),
    502,
  )
  await stop(viewer.page)
  await disconnected(preview)

  // Stop a receiver that has a live stream. Its next Start must create a
  // different endpoint without the publisher's previous permission.
  const second = await start('publish')
  const viewer2 = await start('dial', 'idle')
  await pair(second.page, viewer2.id)
  await pair(viewer2.page, second.id)
  const connected = await open(viewer2.page)
  const ui = connected.frameLocator('iframe')
  await ui.locator('li:nth-child(3):last-child').waitFor()
  await liveStream(ui)
  const disconnectStart = performance.now()
  await stop(viewer2.page)
  await disconnected(connected)
  const disconnectMs = Math.round(performance.now() - disconnectStart)
  assert.equal(await second.page.getByLabel('Your ID').inputValue(), second.id)
  assert.equal(second.page.workers().length, 1)
  assert.notEqual(await endpoint(viewer2.page), viewer2.id)
  await pair(viewer2.page, second.id)
  const deniedAgain = await open(viewer2.page)
  await deniedAgain.frameLocator('iframe').getByRole('alert').waitFor()
  assert.equal(await second.page.locator('#connections').innerText(), '2')
  await stop(viewer2.page)
  await stop(second.page)

  // A tab can lose its worker before pagehide sends an orderly shutdown.
  // Force this ordering so both requests must detect transport loss.
  const closing = await start('publish')
  const last = { page: viewer.page, id: await endpoint(viewer.page) }
  assert.notEqual(last.id, viewer.id)
  await pair(closing.page, last.id)
  await pair(last.page, closing.id)
  const tab = await open(last.page)
  const appTab = tab.frameLocator('iframe')
  await appTab.locator('li:nth-child(3):last-child').waitFor()
  await denyOtherTab()
  assert.equal(await closing.page.locator('#connections').innerText(), '1')
  await other.close()
  const closeMs = await revoke(appTab, async () => {
    const [worker] = closing.page.workers()
    assert.ok(worker)
    await Promise.all([
      worker.waitForEvent('close', { timeout: 5000 }),
      worker.evaluate(() => {
        setTimeout(() => self.close(), 0)
      }),
    ])
    await closing.page.close()
  })
  await stop(last.page)

  // A modified bundle cannot expose an endpoint ID or an active service.
  await publisher.page
    .context()
    .route('**/app.tar.gz', (route) => route.fulfill({ body: 'modified' }))
  await button(publisher.page, 'Start').click()
  await publisher.page
    .locator('#status')
    .filter({ hasText: 'Connection failed' })
    .waitFor()
  assert.equal(await publisher.page.getByLabel('Your ID').inputValue(), '')
  assert.equal(await publisher.page.locator('#connections').innerText(), '0')
  assert.deepEqual(errors, [])
  console.log(
    'Verified paired guest HTTP, isolation, denial and revocation',
    chrome.version(),
  )
  console.log(
    JSON.stringify({
      publisherMs: publisher.startMs,
      receiverMs: viewer.startMs,
      paintMs,
      visibleMs,
      firstDataMs,
      p95Ms: results.p95,
      revokeMs,
      disconnectMs,
      closeMs,
    }),
  )
} finally {
  await browser?.close()
  await lab.close()
  rmSync(home, { recursive: true, force: true })
}
