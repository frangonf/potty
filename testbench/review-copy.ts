// Real browser artifact round trip. No other review, write endpoint or
// network bridge participates after the original is downloaded.
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { serveReview } from '../packaging/review-server.mjs'
import { parseReview } from '../packages/protocol/src/review.ts'
import { assertDisplays } from './preview-cleanup-state.ts'
import { outputDirectory } from './fixture.mjs'

const root = 'dist/review'
assert.equal(readFileSync(root + '/.demo', 'utf8'), 'potty-review-demo-v1\n')
const { review, vite } = JSON.parse(
  readFileSync(root + '/host/config.json', 'utf8'),
)
assert(vite && review, 'Build the demo with --vite')
const before = readFileSync(root + '/host/reviews/' + review + '.bin')
const home = mkdtempSync(join(tmpdir(), 'potty-copy-'))
const lab = await serveReview(root)
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  env: { HOME: home, TMPDIR: home, PATH: process.env.PATH, LANG: 'C.UTF-8' },
  args: [
    '--no-proxy-server',
    '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
  ],
})
const page = await browser.newPage({ viewport: { width: 1376, height: 840 } })
page.setDefaultTimeout(45000)
const errors: string[] = []
page.on('pageerror', (e) => errors.push(e.message))
const button = (name: string) => page.getByRole('button', { name, exact: true })
const click = (name: string) => button(name).click()
const main = page.getByTestId('primary')
const app = main.frameLocator('iframe').frameLocator('iframe')
const capture = async (name: string) => {
  outputDirectory()
  mkdirSync('.potty-dev/review', { recursive: true })
  await page.screenshot({ path: '.potty-dev/review/' + name + '.png' })
}
const download = async (label: string) => {
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    click(label),
  ])
  const bytes = readFileSync(await file.path())
  const sha256 = hash('sha256', bytes)
  assert.equal(
    file.suggestedFilename(),
    'review-' + sha256.slice(0, 12) + '.potty',
  )
  return { bytes, sha256 }
}
async function stop() {
  await click('Stop')
  await click('Stop review')
  await button('Start review').waitFor()
  await assertDisplays(page.context(), [])
  assert.equal(page.workers().length, 0)
}
try {
  await page.goto(lab.origin)
  await page.locator('details.manifest summary').click()
  assert.deepEqual((await download('Download original file')).bytes, before)
  assert.equal(page.workers().length, 0)
  await click('Start review')
  await app.getByText('Call Ana').waitFor()
  const draft = 'Never save data from the database'
  await app.getByLabel('Note').fill(draft)
  await app.getByRole('button', { name: 'Add' }).click()
  await app.getByText(draft).waitFor()
  await click('Files')
  const editor = page.getByLabel('File contents')
  for (const [path, text] of [
    ['limit.mjs', 'export const limit = 200\n'],
    ['Card.jsx', '// Unselected edit\n'],
  ] as const) {
    await main.getByLabel('Selected file').selectOption(path)
    await main.getByLabel('File contents').waitFor()
    await editor.fill(text)
    await click('Save file')
    await main.getByText('Saved ' + path, { exact: true }).waitFor()
  }
  await editor.fill('// Unwritten draft')
  await click('Changes')
  await main.getByLabel('Patch').waitFor()
  const requests: string[] = []
  const guestWrites: boolean[] = []
  // A note submitted in the reopened copy is a service-worker request.
  // Distinguish it from any upload to the site and require local handling.
  let noteOrigin = ''
  page.on('response', (r) => {
    if (r.request().method() === 'POST') guestWrites.push(r.fromServiceWorker())
  })
  page.on('request', (r) => {
    const url = new URL(r.url())
    if (
      noteOrigin &&
      url.origin === noteOrigin &&
      url.pathname === '/api/notes' &&
      r.method() === 'POST'
    )
      return
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      (url.pathname.startsWith('/reviews/') ||
        r.method() !== 'GET' ||
        (!url.hostname.endsWith('.localhost') && url.origin !== lab.origin))
    )
      requests.push(r.method() + ' ' + url.pathname)
  })
  const choose = () => click('Save copy')
  const copy = page.getByRole('dialog', { name: 'Save a runnable copy' })
  await choose()
  await copy.waitFor()
  const ok = button('Create file')
  assert(await ok.isDisabled())
  const include = copy.getByLabel('Include limit.mjs')
  await include.check()
  assert(!(await copy.getByLabel('Include Card.jsx').isChecked()))
  await page.keyboard.press('Escape')
  await choose()
  assert(!(await include.isChecked()))
  await include.check()
  await capture('save-copy')
  await page.setViewportSize({ width: 320, height: 680 })
  assert(
    await copy.evaluate(
      (el) =>
        el.clientWidth >= el.scrollWidth &&
        el.getBoundingClientRect().right <= innerWidth,
    ),
  )
  await capture('save-copy-mobile')
  await click('Create file')
  const file = await download('Download copy')
  await copy.getByText(file.sha256, { exact: true }).waitFor()
  const source = parseReview(before)
  const expected = source.files.find(
    (item) => item.path === 'server/limit.mjs',
  )!
  expected.bytes = Buffer.from('export const limit = 200\n')
  assert.deepEqual(parseReview(file.bytes), source)
  assert(!file.bytes.includes(draft))
  await click('Close')
  await page.setViewportSize({ width: 1376, height: 840 })
  await stop()
  await click('Open review')
  await page.getByLabel('Review file', { exact: true }).setInputFiles({
    name: 'My own fork.potty',
    buffer: file.bytes,
    mimeType: 'application/octet-stream',
  })
  await page.getByRole('heading', { name: 'My own fork.potty' }).waitFor()
  assert.equal(page.workers().length, 0)
  await page.locator('details.manifest summary').click()
  await page.getByText(file.sha256, { exact: true }).waitFor()
  await click('Start review')
  await app.getByText('Call Ana').waitFor()
  assert.equal(await app.locator('li').count(), 3)
  assert.deepEqual(requests, [])
  assert.deepEqual(guestWrites, [])
  noteOrigin = await app.locator('main').evaluate(() => location.origin)
  assert.match(noteOrigin, /^http:\/\/[a-f0-9-]{36}\.localhost:\d+$/)
  await app.getByLabel('Note').fill('a'.repeat(200))
  await app.getByRole('button', { name: 'Add' }).click()
  await app.getByText('a'.repeat(200), { exact: true }).waitFor()
  await click('Changes')
  await main.getByText('No changes to the selected files.').waitFor()
  assert(await button('Save copy').isDisabled())
  await stop()
  assert.deepEqual(requests, [])
  assert.deepEqual(guestWrites, [true])
  assert.deepEqual(errors, [])
  console.log(
    'Reopened a verified, locally edited .potty file with fresh SQLite and no uploads or inherited grants',
  )
} catch (error) {
  console.log((await page.locator('body').innerText()).slice(0, 900), errors)
  await capture('save-copy-failed')
  throw error
} finally {
  await browser.close()
  await lab.close()
  rmSync(home, { force: true, recursive: true })
}
