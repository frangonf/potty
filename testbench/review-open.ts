// Import a file shared out of band. No upload endpoint or local filesystem
// permission is available to the guest. The selected filename stays private.
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium, type Locator, type Page } from 'playwright-core'
import { serveReview } from '../packaging/review-server.mjs'
import { assertDisplays } from './preview-cleanup-state.ts'
import { outputDirectory } from './fixture.mjs'

const root = 'dist/review'
const { review, base } = JSON.parse(
  readFileSync(root + '/host/config.json', 'utf8'),
)
assert(review && base)
const bytes = readFileSync(root + '/host/reviews/' + review + '.bin')
const filename = 'Selected local review.potty'
const lab = await serveReview(root)
const home = mkdtempSync(join(tmpdir(), 'review-file-'))
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, LANG: 'C.UTF-8' },
  args: [
    '--no-proxy-server',
    '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
  ],
})
const reports = '.potty-dev/review'
outputDirectory()
mkdirSync(reports, { recursive: true })
const page = await browser.newPage({ viewport: { width: 1300, height: 875 } })
const errors: string[] = []
const calls: string[] = []
function observe(p: Page) {
  p.setDefaultTimeout(45000)
  p.on('pageerror', (err) => errors.push(err.message))
  p.on('request', (req) => {
    const url = new URL(req.url())
    if (!['http:', 'https:'].includes(url.protocol)) return
    if (url.origin !== lab.origin && !url.hostname.endsWith('.localhost'))
      errors.push('Unexpected request')
    calls.push(req.method() + ' ' + req.url())
  })
}
observe(page)
const button = (p: Page | Locator, name: string) =>
  p.getByRole('button', { name, exact: true })
const pick = (buffer: Buffer, name = filename) =>
  page
    .getByLabel('Review file', { exact: true })
    .setInputFiles({ name, buffer, mimeType: 'application/octet-stream' })
const shot = (name: string) =>
  page.screenshot({ path: join(reports, name + '.png') })
try {
  for (const [missing, guidance] of [
    ['jspi', /WebAssembly JSPI/],
    ['serviceWorker', /Allow service workers/],
  ] as const) {
    const limited = await browser.newPage()
    observe(limited)
    await limited.addInitScript((feature) => {
      if (feature === 'jspi')
        Object.defineProperty(WebAssembly, 'promising', { value: undefined })
      else
        Object.defineProperty(navigator, 'serviceWorker', {
          get() {
            throw Error('Disabled by test policy')
          },
        })
    }, missing)
    await limited.goto(lab.origin + '/?review=' + review)
    await limited
      .getByRole('alert')
      .filter({ hasText: guidance })
      .waitFor({ timeout: 5000 })
    assert.equal(await button(limited, 'Start review').count(), 0)
    assert.equal(await button(limited, 'Prepare Linux').count(), 0)
    assert.equal(limited.workers().length, 0)
    await limited.close()
  }
  const blocked = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  await page.route('**/reviews/' + base + '.json', async (route) => {
    started.resolve()
    await blocked.promise
    await route.fulfill({ status: 410 })
  })
  await page.goto(lab.origin + '/?review=' + review + '&base=' + base)
  await started.promise
  // Optional comparison metadata cannot block primary inspection or Start.
  await button(page, 'Start review').waitFor({ timeout: 5000 })
  assert.equal(page.workers().length, 0)
  blocked.resolve()
  await page.getByText(/Base review unavailable/).waitFor()
  await page.unrouteAll({ behavior: 'wait' })
  await button(page, 'Open review').click()
  const form = page.getByRole('dialog', { name: 'Open a review' })
  await form
    .getByLabel('Review link or ID')
    .fill('https://other.invalid/?review=' + review)
  await button(page, 'Inspect review').click()
  await form.getByRole('alert').waitFor()
  await form
    .getByLabel('Review link or ID')
    .fill(
      lab.origin +
        '/?review=' +
        review +
        '&base=' +
        base +
        '&view=terminal&junk=discard',
    )
  await form.getByLabel('Review link or ID').press('Enter')
  await page.waitForURL(
    lab.origin + '/?review=' + review + '&base=' + base + '&view=terminal',
  )
  await button(page, 'Start review').waitFor()
  await page
    .locator('details.manifest')
    .evaluate((node) => ((node as HTMLDetailsElement).open = true))
  await page.getByText('Base', { exact: true }).waitFor()
  calls.length = 0
  await button(page, 'Open review').click()
  await pick(Buffer.from('not an artifact'))
  await form.getByRole('alert').waitFor()
  assert.equal(page.workers().length, 0)
  await pick(bytes)
  await page.getByRole('heading', { name: filename }).waitFor()
  assert.equal(page.url(), lab.origin + '/')
  assert.ok(!(await page.title()).includes(filename))
  assert.equal(page.workers().length, 0)
  assert.equal(await page.locator('iframe').count(), 0)
  assert.equal(await page.getByText('Artifact verified').count(), 0)
  await page.locator('details.manifest summary').click()
  await page.getByText(hash('sha256', bytes), { exact: true }).waitFor()
  await shot('local-file')
  await button(page, 'Start review').click()
  const main = page.getByTestId('primary')
  const view = main.frameLocator('iframe').frameLocator('iframe')
  await view.getByText('Call Ana').waitFor()
  assert.equal(await button(page, 'Compare base').count(), 0)
  assert.equal(await page.getByText('Share original review').count(), 0)
  assert.equal(await button(page, 'Share').count(), 0)
  await button(page, 'Open another review').click()
  await pick(bytes, 'second.potty')
  await button(page, 'Start second review').waitFor()
  await page
    .getByRole('dialog', { name: 'Open another review' })
    .getByText(/no verified publisher\. Treat its code as untrusted/)
    .waitFor()
  assert.equal(page.workers().length, 1)
  await button(page, 'Start second review').click()
  const other = page.getByTestId('secondary')
  await other
    .frameLocator('iframe')
    .frameLocator('iframe')
    .getByText('Call Ana')
    .waitFor()
  await shot('local-comparison')
  assert.equal(page.workers().length, 2)
  await button(page, 'Stop').click()
  await button(page, 'Stop review').click()
  await button(page, 'Start review').waitFor()
  assert.equal(page.workers().length, 0)
  await assertDisplays(page.context(), [])
  assert.deepEqual(
    calls.filter(
      (s) =>
        s.includes('/reviews/') ||
        s.includes('Selected') ||
        s.includes('second.potty') ||
        !s.startsWith('GET '),
    ),
    [],
  )
  await button(page, 'Close file').click()
  await page.getByRole('heading', { name: 'Open a review' }).waitFor()
  assert.equal(await page.getByText(filename).count(), 0)
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 790 })
    await page.goto(lab.origin + '/?review=' + review + '&view=split')
    await button(page, 'Start review').waitFor()
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    )
    if (width === 320) continue
    await button(page, 'Start review').click()
    await view.getByText('Call Ana').waitFor()
    assert.ok(!(await main.getByRole('separator').isVisible()))
    assert.equal(
      await button(page, 'Application').getAttribute('aria-pressed'),
      'true',
    )
    // Drop the worker through its invalid-message path. The app should
    // disclose that Linux is gone and never retry or replay writes on its own.
    const lost = page.workers()[0]!
    await lost.evaluate(() => setTimeout(() => globalThis.postMessage({}), 10))
    await button(page, 'Start fresh').waitFor()
    assert.equal(page.workers().length, 0)
    await assertDisplays(page.context(), [])
    await button(page, 'Start fresh').click()
    await button(page, 'Start original review').click()
    await view.getByText('Call Ana').waitFor()
    assert.equal(page.workers().length, 1)
    assert.notEqual(page.workers()[0], lost)
    // A replaced fork no longer has its edits. Do not label it as a fork.
    const replacement = page.workers()[0]!
    await button(page, 'Fork').click()
    await button(other, 'Focus').click()
    assert.match((await other.getAttribute('aria-label'))!, /^Fork /)
    const forked = page.workers().find((worker) => worker !== replacement)!
    await forked.evaluate(() => {
      setTimeout(() => globalThis.postMessage({}), 10)
    })
    await button(other, 'Start fresh').click()
    await button(page, 'Start original review').click()
    await other
      .frameLocator('iframe')
      .frameLocator('iframe')
      .getByText('Call Ana')
      .waitFor()
    assert.match((await other.getAttribute('aria-label'))!, /^Second /)
    await button(page, 'Stop').click()
    await button(page, 'Stop review').click()
    await button(page, 'Start review').waitFor()
    await assertDisplays(page.context(), [])
  }
  assert.deepEqual(errors, [])
  console.log(
    'Verified local inspection, no uploads, second guest consent, deep links, optional comparisons and mobile layout.',
  )
} catch (error) {
  console.log((await page.locator('body').innerText()).slice(0, 1000), errors)
  await shot('open-failure')
  throw error
} finally {
  await browser.close()
  await lab.close()
  rmSync(home, { recursive: true, force: true })
}
