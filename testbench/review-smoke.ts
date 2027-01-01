import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PassThrough, Transform } from 'node:stream'
import { chromium, type Locator, type Page } from 'playwright-core'
import { assertDisplays } from './preview-cleanup-state.ts'
import { outputDirectory } from './fixture.mjs'
import { serveReview } from '../packaging/review-server.mjs'

const root = 'dist/review'
const config = JSON.parse(readFileSync(root + '/host/config.json', 'utf8'))
assert.ok(config.review && config.base, 'Build the synthetic review first')
const home = mkdtempSync(join(tmpdir(), 'review-ui-'))
// Hold the first boot's disk reads. Otherwise the entire kernel stage
// can finish between two Playwright polls on loopback.
const gate = Promise.withResolvers<void>()
let hold = true
const lab = await serveReview(root, {
  shape(path: string) {
    if (!hold || !/\.(?:erofs|pack)$/.test(path)) return new PassThrough()
    return new Transform({
      transform(chunk, _, done) {
        void gate.promise.then(() => done(null, chunk))
      },
    })
  },
})
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  env: { HOME: home, TMPDIR: home, PATH: process.env.PATH, LANG: 'C.UTF-8' },
  args: [
    '--no-proxy-server',
    '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
  ],
})
const reports = '.potty-dev/review'
outputDirectory()
mkdirSync(reports, { recursive: true })
const failures: string[] = []
const trace = process.env.POTTY_TRACE === '1'
function observe(p: Page) {
  p.setDefaultTimeout(60000)
  p.on('pageerror', (e) => failures.push(e.message))
  if (trace)
    p.on('console', (message) =>
      console.log(message.type(), message.text().slice(0, 200)),
    )
  p.on('request', (req) => {
    const url = new URL(req.url())
    if (
      ['https:', 'http:'].includes(url.protocol) &&
      url.hostname !== '127.0.0.1' &&
      !url.hostname.endsWith('.localhost')
    )
      failures.push(url.origin)
  })
}
const button = (root: Page | Locator, name: string) =>
  root.getByRole('button', { name, exact: true })
function app(host: Locator) {
  return host.frameLocator('iframe').frameLocator('iframe')
}
const shot = async (page: Page, name: string) => {
  await page.screenshot({
    path: join(reports, name + '.png'),
    animations: 'disabled',
  })
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
    name + ' page overflow',
  )
}
const plain = process.argv.includes('--basic')
const standby = process.argv.includes('--standby')
async function bootId(tab: Page, panel: Locator) {
  const pattern = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/
  const screen = panel.getByLabel('Terminal screen', { exact: true })
  await panel.locator('.shell textarea').focus()
  await tab.keyboard.insertText('cat /proc/sys/kernel/random/boot_id')
  await tab.keyboard.press('Enter')
  await screen.filter({ hasText: pattern }).waitFor({ state: 'attached' })
  return (await screen.textContent())!.match(pattern)![0]!
}
async function standbyReady(tab: Page, next = false) {
  const [worker] = await Promise.all([
    tab.waitForEvent('worker'),
    button(tab, next ? 'Prepare next' : 'Prepare Linux').click(),
  ])
  await tab.getByText('Linux ready', { exact: true }).waitFor()
  return worker
}
const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
observe(page)
try {
  await page.goto(lab.origin)
  await button(page, 'Start review').waitFor()
  await shot(page, 'launch')
  assert.equal(page.workers().length, 0)
  assert.equal(await page.locator('iframe').count(), 0)
  try {
    const [booting] = await Promise.all([
      page.waitForEvent('worker'),
      button(page, 'Start review').click(),
    ])
    await page.getByText('Booting the Linux kernel').waitFor()
    const cancelled = performance.now()
    await Promise.all([
      booting.waitForEvent('close', { timeout: 3000 }),
      button(page, 'Cancel').click(),
    ])
    console.log(
      'Cancelled boot, worker closed in',
      Math.round(performance.now() - cancelled),
      'ms',
    )
  } finally {
    hold = false
    gate.resolve()
  }
  await button(page, 'Start review').waitFor()
  assert.equal(page.workers().length, 0)
  assert.equal(await page.locator('iframe').count(), 0)
  if (standby) {
    const initial = await standbyReady(page)
    await shot(page, 'standby')
    assert.equal(await page.locator('iframe').count(), 0)
    await Promise.all([
      initial.waitForEvent('close', { timeout: 3000 }),
      button(page, 'Release').click(),
    ])
    const [cancelled] = await Promise.all([
      page.waitForEvent('worker'),
      button(page, 'Prepare Linux').click(),
    ])
    await Promise.all([
      cancelled.waitForEvent('close', { timeout: 3000 }),
      button(page, 'Cancel preparation').click(),
    ])
    assert.equal(page.workers().length, 0)
  }
  const starter = standby ? await standbyReady(page) : undefined
  const started = performance.now()
  await button(page, 'Start review').click()
  await page.getByRole('dialog', { name: 'Starting browser Linux' }).waitFor()
  await shot(page, 'loading')
  const main = page.getByTestId('primary')
  const view = app(main)
  await view.getByText('Call Ana').waitFor()
  console.log(
    'Node, Start to visible SQLite data',
    Math.round(performance.now() - started),
    'ms',
  )
  await main.locator('.shell textarea').waitFor({ state: 'attached' })
  await shot(page, 'workspace')
  if (starter) assert.equal(page.workers()[0], starter)
  const firstId = standby ? await bootId(page, main) : undefined
  const divider = main.getByRole('separator')
  await divider.press('ArrowRight')
  assert.equal(await divider.getAttribute('aria-valuenow'), '47')
  await divider.press('ArrowLeft')
  await button(main, 'Add preview').click()
  const extra = main.locator('.display').nth(1)
  await app(extra)
    .getByText(/"server":/)
    .first()
    .waitFor()
  await button(extra, 'Close preview').click()
  await extra.waitFor({ state: 'detached' })
  if (process.argv.includes('--ports')) {
    await main.locator('.shell textarea').focus()
    await page.keyboard.insertText(
      'node -e \'require("node:http").createServer((req,res)=>{res.end("Pocket dashboard")}).listen(7777,"127.0.0.1",()=>console.log("UI","online"))\'',
    )
    await page.keyboard.press('Enter')
    await main
      .getByLabel('Terminal screen', { exact: true })
      .filter({ hasText: 'UI online' })
      .waitFor({ state: 'attached' })
    await button(main, 'Ports').click()
    await button(main, 'Check ports').click()
    await main.getByText('Listening', { exact: true }).first().waitFor()
    await button(main, 'Inspect :7777').click()
    await page
      .getByRole('dialog', { name: 'Preview guest port :7777?' })
      .waitFor()
    await view.getByText('Call Ana').waitFor()
    await button(page, 'Allow up to 5 minutes').click()
    await view.getByText('Pocket dashboard').waitFor()
    assert.equal(
      await view.locator('body').evaluate(async () => {
        const result = await fetch('/write', { method: 'POST' }).catch(
          () => undefined,
        )
        return !!result?.ok
      }),
      false,
    )
    await shot(page, 'temporary')
    const [apart] = await Promise.all([
      page.waitForEvent('popup'),
      button(main, 'Open in new tab').click(),
    ])
    await apart.frameLocator('iframe').getByText('Pocket dashboard').waitFor()
    assert(await button(main, 'Viewing :7777').isDisabled())
    await button(main, 'Revoke :7777').click()
    await view.getByText('Call Ana').waitFor()
    if (!apart.isClosed()) await apart.waitForEvent('close', { timeout: 3000 })
    await button(main, 'Terminal').click()
    await main.locator('.shell textarea').focus()
    await page.keyboard.press('Control+c')
    await main
      .getByLabel('Terminal screen', { exact: true })
      .filter({ hasText: /UI online[\s\S]*potty\$/ })
      .waitFor({ state: 'attached' })
    await button(main, 'Ports').click()
    await button(main, 'Check ports').click()
    await main.getByText('No other listeners', { exact: true }).waitFor()
    assert.equal(await button(main, 'Inspect :7777').count(), 0)
    await button(main, 'Terminal').click()
    console.log(
      'Temporary HTTP view, denial of POST, both displays revoked and listener shutdown verified',
    )
  }
  const note = view.getByLabel('Note')
  const add = async (n: number) => {
    await note.fill('z'.repeat(n))
    await view.getByRole('button', { name: 'Add' }).click()
  }
  await add(199)
  await view.getByText('z'.repeat(199), { exact: true }).waitFor()
  await add(200)
  await view.getByText('Enter up to 200 characters').waitFor()
  await button(main, 'Logs').click()
  await main
    .getByLabel('Service output')
    .filter({ hasText: 'Added a note' })
    .waitFor()
  await button(main, 'Files').click()
  const editor = main.getByRole('textbox', { name: 'File contents' })
  await editor.waitFor()
  assert.match(await editor.inputValue(), /199/)
  await main.getByLabel('Upload a replacement draft').setInputFiles({
    name: 'replacement.mjs',
    mimeType: 'text/plain',
    buffer: Buffer.from('export const limit = 198\n'),
  })
  await main.getByText('Unsaved draft').waitFor()
  assert.match(await editor.inputValue(), /198/)
  await button(main, 'Use original file').click()
  assert.match(await editor.inputValue(), /199/)
  if (process.argv.includes('--repair')) {
    const worker = page.workers()[0]
    await editor.fill('export const limit = ;\n')
    await button(main, 'Save file').click()
    await main.getByText('Saved limit.mjs', { exact: true }).waitFor()
    await button(main, 'Ports').click()
    await button(main, 'Restart api').click()
    await main.getByText('Unavailable', { exact: true }).waitFor()
    assert.equal(page.workers()[0], worker)
    assert.equal(await button(main, 'Open api').isEnabled(), false)
    await shot(page, 'restart-failed')
    await button(main, 'Logs for api').click()
    await main
      .getByLabel('Service output')
      .filter({ hasText: 'SyntaxError' })
      .waitFor()
    await button(main, 'Files').click()
    await main.getByText('Guest file', { exact: true }).waitFor()
    await page.waitForFunction(() =>
      document
        .querySelector<HTMLTextAreaElement>('[aria-label="File contents"]')
        ?.value.includes('= ;'),
    )
    assert.equal(await button(page, 'Reset').isEnabled(), true)
  }
  await editor.fill('export const limit = 200\n')
  await button(main, 'Save file').click()
  await main.getByText('Saved limit.mjs', { exact: true }).waitFor()
  await button(main, 'Changes').click()
  await main
    .getByText(/\+export const limit = 200/)
    .first()
    .waitFor()
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    button(main, 'Export patch').click(),
  ])
  assert.match(
    readFileSync(await download.path(), 'utf8'),
    /diff --git a\/limit.mjs b\/limit.mjs/,
  )
  await shot(page, 'changes')
  await button(main, 'Ports').click()
  await button(main, 'Restart api').click()
  await view.getByText('z'.repeat(199), { exact: true }).waitFor()
  await add(200)
  await view.getByText('z'.repeat(200), { exact: true }).waitFor()
  const other = page.getByTestId('secondary')
  const clone = standby ? await standbyReady(page, true) : undefined
  await button(page, 'Fork').click()
  await app(other).getByText('Call Ana').waitFor()
  assert.equal(page.workers().length, 2)
  assert.equal(await app(other).locator('li').count(), 3)
  assert.equal(await view.locator('li').count(), 5)
  await shot(page, 'fork')
  if (clone) {
    assert(page.workers().includes(clone))
    await button(other, 'Focus').click()
    assert.notEqual(await bootId(page, other), firstId)
    await app(other).getByLabel('Note').fill('x'.repeat(200))
    await app(other).getByRole('button', { name: 'Add' }).click()
    await app(other).getByText('x'.repeat(200), { exact: true }).waitFor()
    assert.equal(await view.locator('li').count(), 5)
  }
  await button(page, 'Close comparison').click()
  await button(page, 'Close second review').click()
  await page.getByTestId('secondary').waitFor({ state: 'detached' })
  // Comparing temporarily hides the additional view. A new iframe would
  // discard its unsaved application state even if the guest stayed live.
  await button(main, 'Add preview').click()
  await extra
    .getByLabel('Preview service')
    .selectOption({ label: 'Application' })
  const first = main.locator('.display').first()
  await app(extra).getByText('Call Ana').waitFor()
  await app(first).getByLabel('Note').fill('Main draft')
  await app(extra).getByLabel('Note').fill('Second draft')
  const extraOrigin = await extra.locator('iframe').getAttribute('src')
  assert.ok(extraOrigin)
  const comparing = standby ? await standbyReady(page, true) : undefined
  await button(page, 'Compare base').click()
  await app(other).getByText('Call Ana').waitFor()
  assert.equal(await app(other).locator('li').count(), 3)
  if (comparing) assert(page.workers().includes(comparing))
  await shot(page, 'comparison')
  assert.equal(await extra.isVisible(), false)
  await button(main, 'Focus').click()
  await extra.waitFor()
  assert.equal(await extra.locator('iframe').getAttribute('src'), extraOrigin)
  assert.equal(await app(first).getByLabel('Note').inputValue(), 'Main draft')
  assert.equal(await app(extra).getByLabel('Note').inputValue(), 'Second draft')
  await button(extra, 'Close preview').click()
  await extra.waitFor({ state: 'detached' })
  await button(page, 'Close comparison').click()
  await button(page, 'Close second review').click()
  await page.getByTestId('secondary').waitFor({ state: 'detached' })
  const spare = standby ? await standbyReady(page, true) : undefined
  const startedReset = performance.now()
  await button(page, 'Reset').click()
  if (spare)
    await Promise.all([
      spare.waitForEvent('close', { timeout: 3000 }),
      button(page, 'Reset environment').click(),
    ])
  else await button(page, 'Reset environment').click()
  await view
    .getByText('z'.repeat(199), { exact: true })
    .waitFor({ state: 'hidden' })
  await view.getByText('Call Ana').waitFor()
  assert.equal(await view.locator('li').count(), 3)
  console.log(
    'Reset to visible SQLite seed',
    Math.round(performance.now() - startedReset),
    'ms including confirmation',
  )
  await button(page, 'Stop').click()
  await Promise.all([
    page.workers()[0]!.waitForEvent('close', { timeout: 15000 }),
    button(page, 'Stop review').click(),
  ])
  await button(page, 'Start review').waitFor()
  assert.equal(page.workers().length, 0)

  await assertDisplays(page.context(), [])
  if (config.vite && !plain) {
    await button(page, 'Live edits').click()
    if (standby) {
      // Changing mode must synchronously release the old configuration.
      const [loading] = await Promise.all([
        page.waitForEvent('worker'),
        button(page, 'Prepare Linux').click(),
      ])
      await Promise.all([
        loading.waitForEvent('close', { timeout: 3000 }),
        button(page, 'Preview').click(),
      ])
      assert.equal(page.workers().length, 0)
      await button(page, 'Live edits').click()
    }
    const hot = standby ? await standbyReady(page) : undefined
    if (hot) await shot(page, 'vite-ready')
    const activating = performance.now()
    await button(page, 'Start review').click()
    await view.getByText('Call Ana').waitFor({ timeout: 140000 })
    if (hot) {
      assert.equal(page.workers().length, 1)
      assert.equal(page.workers()[0], hot)
      console.log(
        'Prepared Vite to visible SQLite data',
        Math.round(performance.now() - activating),
        'ms',
      )
    }
    await note.fill('Unsaved text')
    await main.locator('.shell textarea').focus()
    await page.keyboard.insertText(
      "sed -i 's/Field notes/Hello from Linux/' Card.jsx",
    )
    await page.keyboard.press('Enter')
    await view
      .getByRole('heading', { name: 'Hello from Linux' })
      .waitFor({ timeout: 20000 })
    assert.equal(await note.inputValue(), 'Unsaved text')
    await shot(page, 'hmr')
    await button(main, 'Files').click()
    await main.getByLabel('Selected file').selectOption('Card.jsx')
    await editor.fill(
      (await editor.inputValue()).replace(
        'Hello from Linux',
        'Edited in the browser',
      ),
    )
    await button(main, 'Save file').click()
    await view
      .getByRole('heading', { name: 'Edited in the browser' })
      .waitFor({ timeout: 20000 })
    assert.equal(await note.inputValue(), 'Unsaved text')
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      button(main, 'Open in new tab').click(),
    ])
    await popup
      .frameLocator('iframe')
      .getByText('Edited in the browser')
      .waitFor()
    await popup.close()
    if (hot) {
      const fork = await standbyReady(page, true)
      await button(page, 'Fork').click()
      await app(other)
        .getByRole('heading', { name: 'Edited in the browser' })
        .waitFor()
      assert.equal(page.workers().length, 2)
      assert(page.workers().includes(fork))
      assert.equal(await app(other).getByLabel('Note').inputValue(), '')
      assert.equal(await note.inputValue(), 'Unsaved text')
      await button(page, 'Close comparison').click()
      await Promise.all([
        fork.waitForEvent('close', { timeout: 15000 }),
        button(page, 'Close second review').click(),
      ])
      await other.waitFor({ state: 'detached' })
      assert.equal(page.workers().length, 1)
      assert.equal(page.workers()[0], hot)
    }
    await main.getByLabel('Preview service').selectOption('api')
    await view
      .getByText(/"server":/)
      .first()
      .waitFor()
    await button(page, 'Stop').click()
    await button(page, 'Stop review').click()
    await button(page, 'Start review').waitFor()
  }
  if (config.fastapi && !plain) {
    await page.getByLabel('Example').selectOption(config.examples[1].id)
    await button(page, 'Start review').click()
    await view.getByText('Call Ana').waitFor()
    await view.getByText(/Python/).waitFor()
    await shot(page, 'python')
    await button(page, 'Stop').click()
    await button(page, 'Stop review').click()
    await button(page, 'Start review').waitFor()
  }
  const board = config.examples.find((item: { name: string }) =>
    item.name.startsWith('Parcel board'),
  )
  if (process.argv.includes('--services'))
    assert.ok(board, 'Install the multi-service example')
  if (board) {
    await page.goto(lab.origin + '/?review=' + board.id)
    await page.getByText('Watch a delivery', { exact: true }).waitFor()
    await button(page, 'Start review').click()
    await view.getByText('Crate 4').waitFor({ timeout: 135000 })
    await view.getByLabel('Parcel').fill('Station 12')
    await view.getByRole('button', { name: 'Add' }).click()
    await view.getByText('Station 12').waitFor()
    await view.getByRole('button', { name: 'Scan' }).click()
    await view.getByText('1 · Sorting').waitFor()
    await view.getByRole('button', { name: 'Continue' }).click()
    await view.getByText('2 · Delivered').waitFor()
    await button(page, 'Split').click()
    await button(main, 'Ports').click()
    assert.equal(await main.locator('.ports .port-id').count(), 3)
    await shot(page, 'services')
    const picker = main.getByLabel('Preview service')
    await picker.selectOption('static')
    await view.getByText(/"arm64"/).waitFor()
    await picker.selectOption('hono')
    await view.getByText(/"waiting":false/).waitFor()
    await picker.selectOption('express')
    await view.getByText(/Station 12/).waitFor()
    await picker.selectOption('')
    await view.getByText('Station 12').waitFor()
    await button(main, 'Restart hono').click()
    await view.getByText('Station 12').waitFor()
    await button(page, 'Stop').click()
    await button(page, 'Stop review').click()
    await button(page, 'Start review').waitFor()
    console.log(
      'Multi-service preview, live delivery, port switching and isolated restart passed',
    )
  }
  const clay = config.examples.find((item: { name: string }) =>
    item.name.startsWith('Clay Club'),
  )
  if (process.argv.includes('--django'))
    assert.ok(clay, 'Install the Django example')
  if (clay) {
    await page.getByLabel('Example').selectOption(clay.id)
    await page.getByText('Reserve a seat', { exact: true }).waitFor()
    await page.getByText('Python', { exact: true }).waitFor()
    assert.equal(page.workers().length, 0)
    await button(page, 'Start review').click()
    const seats = (n: number) =>
      view.getByText(n + ' seats left', { exact: true })
    await seats(9).waitFor({ timeout: 135000 })
    await view
      .getByRole('button', { name: 'Reserve Hand-thrown bowls' })
      .click()
    await seats(8).waitFor()
    await shot(page, 'clay-club')
    await button(page, 'Split').click()
    await button(main, 'Ports').click()
    assert.equal(await main.locator('.ports .port-id').count(), 2)
    const picker = main.getByLabel('Preview service')
    await picker.selectOption('capacity')
    await view.getByText('{}', { exact: true }).waitFor()
    await picker.selectOption('workshops')
    await view.getByText(/"django":\s*"5\.2\.20"/).waitFor()
    await picker.selectOption('')
    await seats(8).waitFor()
    await button(main, 'Restart workshops').click()
    await seats(8).waitFor({ timeout: 135000 })
    await button(page, 'Reset').click()
    await button(page, 'Reset environment').click()
    await seats(9).waitFor()
    await button(page, 'Stop').click()
    await button(page, 'Stop review').click()
    await button(page, 'Start review').waitFor()
    await assertDisplays(page.context(), [])
    assert.equal(page.workers().length, 0)
    console.log(
      'Clay Club, Rust capacity, Django restart, SQLite persistence and reset passed',
    )
  }
  const night = config.examples.find((item: { name: string }) =>
    item.name.startsWith('Night shift'),
  )
  if (process.argv.includes('--next'))
    assert.ok(night, 'Install the Next.js example')
  if (night) {
    await page.getByLabel('Example').selectOption(night.id)
    await page.getByText('Plan an exposure', { exact: true }).waitFor()
    assert.equal(page.workers().length, 0)
    if (standby) await standbyReady(page)
    await button(page, 'Start review').click()
    await view
      .getByRole('heading', { name: 'Orion Nebula' })
      .waitFor({ timeout: 150000 })
    await view.getByText('60 seconds', { exact: true }).waitFor()
    await view.getByRole('button', { name: 'Add exposure' }).click()
    await view.getByText('90 seconds', { exact: true }).waitFor()
    await shot(page, 'night-shift')
    await view.getByRole('link', { name: 'The Moon' }).click()
    await view.getByText('20 seconds', { exact: true }).waitFor()
    await button(page, 'Stop').click()
    await button(page, 'Stop review').click()
    await button(page, 'Start review').waitFor()
    await assertDisplays(page.context(), [])
    assert.equal(page.workers().length, 0)
    console.log(
      'Night shift, Next.js SSR, hydration and full navigation passed',
    )
  }
  const mobile = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  observe(mobile)
  await mobile.goto(lab.origin)
  await button(mobile, 'Start review').waitFor()
  await shot(mobile, 'mobile-launch')
  if (standby) {
    await standbyReady(mobile)
    await shot(mobile, 'mobile-standby')
  }
  await button(mobile, 'Start review').tap()
  await app(mobile.getByTestId('primary')).getByText('Call Ana').waitFor()
  await shot(mobile, 'mobile-application')
  await button(mobile, 'Workbench').tap()
  await mobile.locator('.shell textarea').waitFor({ state: 'attached' })
  await shot(mobile, 'mobile-workbench')
  if (standby) {
    await standbyReady(mobile, true)
    await shot(mobile, 'mobile-standby-next')
    assert.equal(mobile.workers().length, 2)
  }
  await mobile.close()
  await page.goto(lab.origin + '/?review=' + '0'.repeat(64))
  await page.getByRole('alert').waitFor()
  assert.equal(page.workers().length, 0)
  assert.deepEqual(failures, [])
  console.log('Review smoke passed', reports)
} catch (error) {
  if (!page.isClosed()) {
    await page
      .screenshot({ path: join(reports, 'failure.png') })
      .catch(() => {})
    for (const frame of page.frames())
      console.log(
        frame.url(),
        (
          await frame
            .locator('body')
            .innerText({ timeout: 1000 })
            .catch(() => '')
        ).slice(0, 500),
      )
  }
  console.log('Page errors', failures)
  throw error
} finally {
  await browser.close()
  await lab.close()
  rmSync(home, { recursive: true, force: true })
}
