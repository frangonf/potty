// Browser checks for the same notebook in the compiled review and Vite.
// Run --fixture for just the deterministic empty and failed API responses.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium, type Page } from 'playwright-core'
import { writeNotes } from '../examples/branch/build.mjs'
import { serveReview } from '../packaging/review-server.mjs'
import { outputDirectory } from './fixture.mjs'

const { values } = parseArgs({
  options: {
    site: { type: 'string', default: 'dist/review' },
    fixture: { type: 'boolean' },
  },
})
outputDirectory()
const reports = mkdtempSync('.potty-dev/field-notes-')
const home = mkdtempSync(resolve(reports, 'test-'))
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  env: { HOME: home, TMPDIR: home, PATH: process.env.PATH, LANG: 'C.UTF-8' },
  args: [
    '--no-proxy-server',
    '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
  ],
})
const errors: string[] = []
const shot = (page: Page, name: string) =>
  page.screenshot({ path: join(reports, name + '.png') })
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
async function open(phone = false) {
  const page = await browser.newPage({
    viewport: phone
      ? { width: 360, height: 740 }
      : { width: 1440, height: 920 },
    isMobile: phone,
    hasTouch: phone,
  })
  page.setDefaultTimeout(6000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (
      ['https:', 'http:'].includes(url.protocol) &&
      url.hostname !== '127.0.0.1' &&
      !url.hostname.endsWith('.localhost')
    )
      errors.push(url.origin)
  })
  return page
}

async function failures() {
  const page = await open(true)
  const root = join(home, 'compiled')
  await writeNotes(root)
  const read = Promise.withResolvers<void>()
  const write = Promise.withResolvers<void>()
  let gets = 0
  let posts = 0
  const entries: { id: number; text: string }[] = []
  await page.route('**/*', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/api/notes') {
      if (request.method() === 'POST') {
        if (++posts > 1)
          return route.fulfill({ status: 403, body: 'Writes disabled' })
        await write.promise
        // The response is lost after the write. Never replay it on retry.
        entries.push({ id: 1, text: JSON.parse(request.postData()!).text })
        return route.abort()
      }
      if (++gets === 1) {
        await read.promise
        return route.fulfill({ status: 503 })
      }
      if (gets === 2) return route.fulfill({ json: { notes: [null] } })
      return route.fulfill({ json: { server: 'Test fixture', notes: entries } })
    }
    if (['/', '/app.js', '/app.css'].includes(path))
      return route.fulfill({
        path: join(root, 'dist', path === '/' ? 'index.html' : path),
      })
    return route.abort()
  })
  await page.goto('http://127.0.0.1/')
  const input = page.getByLabel('Note')
  const add = button(page, 'Add')
  await page.getByText('Loading notes…').waitFor()
  assert(await add.isDisabled())
  await input.fill('Retain this draft')
  read.resolve()
  await page.getByRole('alert').waitFor()
  await button(page, 'Retry').click()
  await button(page, 'Retry').click()
  await page.getByText('No entries yet.').waitFor()
  assert.equal(await input.inputValue(), 'Retain this draft')
  await input.press('Enter')
  await page.getByText('Saving…').waitFor()
  assert(await add.isDisabled())
  await input.press('Enter')
  write.resolve()
  await page.getByRole('alert').waitFor()
  assert.equal(await input.inputValue(), 'Retain this draft')
  await button(page, 'Refresh entries').click()
  await page.locator('li').filter({ hasText: 'Retain this draft' }).waitFor()
  assert.equal(await page.getByRole('alert').count(), 0)
  assert.equal(posts, 1)
  assert.equal(gets, 4)
  await input.fill('Unavailable write')
  await add.click()
  await page.getByText('Writes disabled').waitFor()
  assert.equal(await input.getAttribute('aria-invalid'), 'false')
  assert.equal(await input.inputValue(), 'Unavailable write')
  await page.close()
}

async function guest(origin: string, mode: 'compiled' | 'vite' | 'fastapi') {
  const phone = mode === 'fastapi'
  const page = await open(phone)
  await page.goto(origin)
  if (mode === 'vite') await button(page, 'Live edits').click()
  if (phone) await page.getByLabel('Example').selectOption({ index: 1 })
  const start = button(page, 'Start review')
  if (phone) await start.tap()
  else await start.click()
  const host = page.getByTestId('primary')
  const view = host.frameLocator('iframe').frameLocator('iframe')
  const input = view.getByLabel('Note')
  const add = view.getByRole('button', { name: 'Add', exact: true })
  await view.getByText('Call Ana').waitFor({ timeout: 140000 })
  await view
    .getByRole('heading', { name: 'Field notes', exact: true })
    .waitFor()
  const rows = view.locator('ul li')
  assert.deepEqual(await rows.allTextContents(), [
    'Check the north fence',
    'Refill the feeder',
    'Call Ana',
  ])
  assert.match(
    await view.locator('footer').innerText(),
    phone ? /Python/ : mode === 'vite' ? /Vite/ : /Node/,
  )
  await shot(page, mode)
  const short = 'n'.repeat(199)
  const full = short + '!'
  assert.equal(await input.getAttribute('maxlength'), '200')
  assert.equal(await input.getAttribute('aria-describedby'), 'limit')
  if (mode === 'vite') {
    const draft = 'Look for fox tracks below the pines.'
    await input.fill(draft)
    await host.locator('.shell textarea').focus()
    await page.keyboard.insertText("sed -i 's/Field notes/Ridge log/' Card.jsx")
    await page.keyboard.press('Enter')
    await view
      .getByRole('heading', { name: 'Ridge log' })
      .waitFor({ timeout: 20000 })
    assert.equal(await input.inputValue(), draft)
    await view.getByText(draft.length + ' / 200').waitFor()
    await shot(page, 'hmr')
  }
  if (phone) await input.tap()
  await input.fill(short)
  await view.getByText('199 / 200').waitFor()
  await input.press('Tab')
  assert(await add.evaluate((el) => el.matches(':focus-visible')))
  if (phone) await add.tap()
  else await add.press('Enter')
  await rows.filter({ hasText: short }).waitFor()
  assert.equal(await input.inputValue(), '')
  await input.fill(full)
  await view.getByText('200 / 200').waitFor()
  await input.press('Enter')
  if (phone) {
    await rows.nth(4).waitFor()
    assert.equal(await rows.nth(4).textContent(), full)
    await page.setViewportSize({ width: 320, height: 640 })
    assert(
      await host
        .getByLabel('Preview service')
        .evaluate((el: HTMLSelectElement) => {
          const font = getComputedStyle(el)
          const ctx = document.createElement('canvas').getContext('2d')!
          ctx.font = [font.fontWeight, font.fontSize, font.fontFamily].join(' ')
          const content = ctx.measureText(el.selectedOptions[0]!.text).width
          const space =
            el.clientWidth -
            parseFloat(font.paddingLeft) -
            parseFloat(font.paddingRight)
          return (
            content + 22 <= space &&
            document.documentElement.scrollWidth <= innerWidth
          )
        }),
      'The selected application and disclosure arrow fit the mobile toolbar',
    )
    assert(
      await view
        .locator('h1')
        .evaluate(
          (title) =>
            title.clientHeight <=
            parseFloat(getComputedStyle(title).lineHeight) + 1,
        ),
      'The original title fits even on the smallest phone',
    )
  } else {
    const alert = view.getByRole('alert')
    await alert.waitFor()
    assert.equal(await alert.textContent(), 'Enter up to 200 characters')
    assert.equal(await input.inputValue(), full)
    await shot(page, mode + '-validation')
    assert.equal(await input.getAttribute('aria-invalid'), 'true')
    await input.fill('A new observation')
    assert.equal(await alert.count(), 0)
  }
  assert(
    await rows
      .last()
      .evaluate(
        (li) =>
          li.scrollWidth <= li.clientWidth &&
          document.documentElement.scrollWidth <= innerWidth,
      ),
  )
  await shot(page, mode + '-long')
  await button(page, 'Stop').click()
  await button(page, 'Stop review').click()
  await start.waitFor()
  assert.equal(page.workers().length, 0)
  await page.close()
}

try {
  await failures()
  if (!values.fixture) {
    assert.equal(
      readFileSync(join(values.site, '.demo'), 'utf8'),
      'potty-review-demo-v1\n',
    )
    const lab = await serveReview(values.site)
    try {
      await guest(lab.origin, 'compiled')
      await guest(lab.origin, 'fastapi')
      await guest(lab.origin, 'vite')
    } finally {
      await lab.close()
    }
  }
  assert.deepEqual(errors, [])
  console.log('Field notes checks passed', reports)
} finally {
  await browser.close()
  rmSync(home, { recursive: true, force: true })
}
