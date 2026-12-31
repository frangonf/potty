// The demo, home, downloads, screenshots and browser profile are test-owned.
// Measurements use the actual app, its overlays and isolated guest displays.
import assert from 'node:assert/strict'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import {
  chromium,
  type Browser,
  type Locator,
  type Page,
} from 'playwright-core'
import { buildReviewSite } from '../packaging/review-site.mjs'
import { serveReview } from '../packaging/review-server.mjs'

mkdirSync('.potty-dev', { recursive: true })
assert(lstatSync('.potty-dev').isDirectory())
const work = mkdtempSync(resolve('.potty-dev/review-mobile-'))
const home = mkdtempSync(join(work, 'test-'))
const site = process.argv[2] ?? join(home, 'site')
const failed: string[] = []
let lab: Awaited<ReturnType<typeof serveReview>> | undefined
let browser: Browser | undefined
console.log('Review captures', work)

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole('button', { name, exact: true })
const active = (target: Locator) =>
  target.evaluate((el) => el === document.activeElement)
const issue = (ok: boolean, why: string) => {
  if (!ok) {
    failed.push(why)
    console.warn(why)
  }
}
async function size(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height })
  await page.evaluate(
    () =>
      new Promise<void>((ok) =>
        requestAnimationFrame(() => requestAnimationFrame(() => ok())),
      ),
  )
}
async function capture(page: Page, name: string) {
  await page.screenshot({
    path: join(work, name + '.png'),
    animations: 'disabled',
  })
  const result = await page.evaluate(() => {
    const root =
      document.querySelector('dialog[open]') ??
      document.querySelector('.workspace')
    const problems: string[] = []
    if (document.documentElement.scrollWidth > innerWidth)
      problems.push('horizontal page scroll')
    if (!root) return problems
    const interactive =
      'button,select,input:not([hidden]),textarea[aria-label="File contents"],[role="separator"]'
    for (const node of root.querySelectorAll<HTMLElement>(interactive)) {
      const rect = node.getBoundingClientRect()
      if (!rect.width || !rect.height) continue
      const title =
        node.getAttribute('aria-label') || node.innerText || node.tagName
      const x = rect.x + rect.width / 2
      const y = rect.y + rect.height / 2
      if (node.matches('textarea') && rect.height < 55)
        problems.push(title + ' only ' + Math.round(rect.height) + 'px high')
      if (rect.left < -1 || rect.right > innerWidth + 1)
        problems.push(title + ' outside viewport width')
      if (rect.width < 24 && !node.matches('input,[role="separator"]'))
        problems.push(title + ' only ' + Math.round(rect.width) + 'px wide')
      if (node.matches('button') && node.scrollWidth > node.clientWidth + 2)
        problems.push(title + ' content overflow')
      if (
        y < 0 ||
        y >= innerHeight ||
        node.closest('dialog,.ports,.shell-links') ||
        node.matches('input')
      )
        continue
      const center = document.elementFromPoint(x, y)
      if (!node.contains(center))
        problems.push(title + ' covered by ' + center?.tagName)
    }
    for (const pane of root.querySelectorAll<HTMLElement>(
      '.screen, .changes pre',
    )) {
      const r = pane.getBoundingClientRect()
      if (r.width && r.height < 78)
        problems.push(
          (pane.className || pane.tagName) +
            ' only ' +
            Math.round(r.height) +
            'px high',
        )
    }
    return problems
  })
  for (const problem of result) issue(false, name + ' ' + problem)
}
async function tab(page: Page, target: Locator, backwards = false) {
  for (let i = 0; i < 45; i++) {
    if (await active(target)) return
    if (
      await page.evaluate(
        () => !!document.activeElement?.closest('.potty-terminal'),
      )
    )
      await page.keyboard.press('Control+Shift+F2')
    await page.keyboard.press(backwards ? 'Shift+Tab' : 'Tab')
  }
  throw Error('Could not tab to ' + target)
}
async function modal(page: Page, trigger: string, title: string) {
  const opener = button(page, trigger)
  await tab(page, opener)
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: title, exact: true })
  await dialog.waitFor()
  issue(
    await dialog.evaluate((el) => el.contains(document.activeElement)),
    title + ' missing dialog focus',
  )
  await capture(page, 'dialog-' + trigger.replaceAll(' ', '-'))
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  issue(await active(opener), trigger + ' did not regain keyboard focus')
}

async function scenario(browser: Browser, origin: string, mobile: boolean) {
  const context = await browser.newContext({
    viewport: mobile
      ? { width: 320, height: 568 }
      : { width: 1366, height: 840 },
    isMobile: mobile,
    hasTouch: mobile,
    acceptDownloads: true,
    reducedMotion: 'reduce',
  })
  context.setDefaultTimeout(7500)
  context.on('weberror', (e) => failed.push(e.error().message))
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (
      url.origin === origin ||
      (url.protocol === 'http:' &&
        /^[a-f0-9-]{36}\.localhost$/.test(url.hostname) &&
        url.port === new URL(origin).port)
    )
      return route.continue()
    failed.push('Unexpected request ' + url.origin)
    return route.abort()
  })
  const page = await context.newPage()
  const main = page.getByTestId('primary')
  const other = page.getByTestId('secondary')
  const view = (host: Locator) =>
    host.frameLocator('iframe').frameLocator('iframe')
  const app = view(main)
  const first = (name: string) => button(main, name)
  const action = (name: string) => button(page, name)
  const keyboard = async (target: Locator, back = false) => {
    await tab(page, target, back)
    await page.keyboard.press('Enter')
  }
  const interact = async (target: Locator) =>
    mobile ? target.tap() : keyboard(target)
  const start = action('Start review')
  const file = main.getByRole('textbox', { name: 'File contents' })
  const label = mobile ? 'phone' : 'desktop'
  try {
    await page.goto(origin)
    await start.waitFor()
    await capture(page, label + '-launch')
    issue(
      await start.evaluate(
        (el) => el.getBoundingClientRect().bottom <= innerHeight - 8,
      ),
      label + ' Start below fold',
    )
    issue(
      await start.evaluate((el) => {
        const notice = document.getElementById(
          el.getAttribute('aria-describedby') ?? '',
        )
        if (!notice?.textContent?.includes('secrets')) return false
        const rect = notice.getBoundingClientRect()
        return (
          rect.height > 0 &&
          rect.top >= 0 &&
          rect.bottom <= el.getBoundingClientRect().top
        )
      }),
      label + ' trust notice must be visible above Start and describe it',
    )
    assert.equal(page.workers().length, 0)
    if (!mobile) await modal(page, 'Open review', 'Open a review')
    await interact(start)
    await app.getByText('Call Ana').waitFor({ timeout: 80000 })
    await capture(page, label + '-running')
    assert.equal(page.workers().length, 1)
    if (mobile) {
      await app.getByLabel('Note').tap()
      await page.keyboard.insertText('pending observation')
      await size(page, 390, 844)
      await interact(first('Add preview'))
      const second = main.locator('.display').nth(1)
      await view(second)
        .getByText(/"server":/)
        .first()
        .waitFor()
      await capture(page, 'phone-dual')
      await size(page, 640, 320)
      await capture(page, 'phone-dual-landscape')
      await size(page, 568, 320)
      await capture(page, 'phone-dual-small')
      await interact(button(second, 'Close preview'))
      await size(page, 320, 640)
      assert.equal(
        await app.getByLabel('Note').inputValue(),
        'pending observation',
      )
      await interact(action('Workbench'))
    } else {
      issue(await active(action('Split')), 'Start lost keyboard focus')
      await modal(page, 'Share', 'Share original review')
      await modal(page, 'Connect', 'Connections')
      await modal(page, 'Open another review', 'Open another review')
    }
    await interact(first('Files'))
    await file.waitFor()
    if (mobile) await file.tap()
    else await tab(page, file)
    const original = await file.inputValue()
    assert.match(original, /199/)
    await page.keyboard.press('Control+a')
    await page.keyboard.insertText(original.replace('199', '200'))
    await main.getByText('Unsaved draft').waitFor()
    await capture(page, label + '-draft')
    if (mobile) {
      await size(page, 640, 320)
      await capture(page, 'phone-files-landscape')
      await size(page, 360, 760)
      await interact(action('Reset'))
      await page.getByText('There is an unsaved draft.').waitFor()
      await capture(page, 'phone-draft-cancel')
      await action('Cancel').tap()
      assert.equal(await file.inputValue(), original.replace('199', '200'))
      await interact(first('Save file'))
      await main.getByText('Saved limit.mjs', { exact: true }).waitFor()
    } else {
      await page.keyboard.press('Control+s')
      await page.keyboard.insertText('// pending draft')
      issue(await active(file), 'Ctrl+S lost focus in the editor')
      issue(
        (await file.inputValue()).endsWith('// pending draft'),
        'Keystrokes after Ctrl+S were lost',
      )
      await main.getByText('Working…').waitFor({ state: 'hidden' })
      issue(
        await main.getByText('Unsaved draft').isVisible(),
        'Saving one version marked newer changes clean',
      )
    }
    await interact(first('Changes'))
    await main
      .getByText(/\+export const limit = 200/)
      .first()
      .waitFor()
    await capture(page, label + '-changes')
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      interact(first('Export patch')),
    ])
    const patch = readFileSync(await download.path(), 'utf8')
    assert.match(patch, /\+export const limit = 200/)
    assert(!patch.includes('pending draft'))
    await interact(first('Save copy'))
    const copy = page.getByRole('dialog', { name: 'Save a runnable copy' })
    await copy.waitFor()
    const check = page.getByLabel('Include limit.mjs')
    if (mobile) await check.tap()
    else {
      await tab(page, check)
      await page.keyboard.press('Space')
    }
    await capture(page, label + '-copy')
    await interact(action('Create file'))
    await action('Download copy').waitFor()
    issue(
      await copy.evaluate((el) => el.contains(document.activeElement)),
      label + ' generated copy lost keyboard focus',
    )
    if (!mobile) {
      await keyboard(action('Change selection'))
      await action('Create file').waitFor()
      issue(
        await copy.evaluate((el) => el.contains(document.activeElement)),
        'Change selection lost dialog focus',
      )
      await size(page, 360, 740)
      await capture(page, 'desktop-rotated-copy')
    }
    await page.keyboard.press('Escape')
    await copy.waitFor({ state: 'detached' })
    if (!mobile) {
      issue(
        await active(action('Application')),
        'Dismiss after rotation lost keyboard focus',
      )
      await size(page, 768, 1024)
      await keyboard(action('Split'))
      const separator = main.getByRole('separator')
      await tab(page, separator)
      for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowLeft')
      assert.equal(await separator.getAttribute('aria-valuenow'), '28')
      await capture(page, 'tablet-split-left')
      for (let i = 0; i < 16; i++) await page.keyboard.press('ArrowRight')
      assert.equal(await separator.getAttribute('aria-valuenow'), '72')
      await capture(page, 'tablet-split-right')
      await size(page, 844, 390)
      await capture(page, 'tablet-split-landscape')
      await size(page, 1366, 840)
    } else {
      await size(page, 640, 320)
      await capture(page, 'phone-changes-landscape')
      await size(page, 320, 640)
    }
    await interact(first('Ports'))
    await first('Restart api').waitFor()
    await capture(page, label + '-ports')
    await interact(first('Restart api'))
    await page.getByRole('dialog').waitFor({ state: 'hidden', timeout: 45000 })
    if (mobile) await interact(action('Application'))
    else {
      await keyboard(first('Files'))
      await file.waitFor()
      assert((await file.inputValue()).endsWith('// pending draft'))
      await main.getByText('Unsaved draft').waitFor()
    }
    await app.getByText('Call Ana').waitFor({ timeout: 30000 })
    const note = app.getByLabel('Note')
    if (mobile) await note.tap()
    else await tab(page, note)
    await page.keyboard.insertText('x'.repeat(200))
    await page.keyboard.press('Enter')
    await app.getByText('x'.repeat(200), { exact: true }).waitFor()
    await interact(action('Compare base'))
    await view(other).getByText('Call Ana').waitFor({ timeout: 80000 })
    assert.equal(page.workers().length, 2)
    assert.equal(await view(other).locator('li').count(), 3)
    assert.equal(await app.locator('li').count(), 4)
    await capture(page, label + '-compare')
    if (mobile) {
      await size(page, 640, 320)
      await capture(page, 'phone-compare-landscape')
      await size(page, 568, 320)
      await capture(page, 'phone-compare-small')
      await size(page, 390, 844)
    } else {
      issue(await active(action('Compare')), 'Compare lost keyboard focus')
      await interact(action('Close comparison'))
      await action('Close second review').waitFor()
      assert(!/unsaved draft/i.test(await page.getByRole('dialog').innerText()))
      await page.keyboard.press('Escape')
      await page.getByRole('dialog').waitFor({ state: 'detached' })
    }
    await interact(button(other, 'Focus'))
    if (!mobile)
      issue(
        await active(page.locator('.tabs [aria-pressed="true"]')),
        'Focus did not select the active review tab',
      )
    await capture(page, label + '-secondary')
    if (mobile) await interact(action('Workbench'))
    await interact(button(other, 'Files'))
    const secondary = other.getByLabel('File contents')
    await secondary.waitFor()
    if (mobile) await secondary.tap()
    else await tab(page, secondary)
    await page.keyboard.insertText('draft')
    await other.getByText('Unsaved draft').waitFor()
    await interact(action('Close comparison'))
    const close = action('Close second review')
    await close.waitFor()
    await capture(page, label + '-discard-second')
    issue(
      /unsaved draft/i.test(await page.getByRole('dialog').innerText()),
      label + ' no warning about unsaved secondary draft',
    )
    await interact(close)
    await other.waitFor({ state: 'detached' })
    if (!mobile) {
      await interact(action('Reset'))
      await interact(action('Reset environment'))
      await page
        .getByRole('dialog')
        .waitFor({ state: 'hidden', timeout: 45000 })
      await app.getByText('Call Ana').waitFor({ timeout: 30000 })
      issue(await active(action('Split')), 'Reset lost keyboard focus')
    }
    await interact(action('Stop'))
    await interact(action('Stop review'))
    await start.waitFor()
    if (!mobile) issue(await active(start), 'Stop lost keyboard focus')
    assert.equal(page.workers().length, 0)
  } catch (error) {
    await page
      .screenshot({ path: join(work, label + '-failure.png') })
      .catch(() => {})
    console.error(
      'Failure',
      label,
      await page.evaluate(() =>
        document.activeElement?.outerHTML.slice(0, 200),
      ),
    )
    throw error
  } finally {
    await context.close()
  }
}

try {
  const original = process.env.TMPDIR
  process.env.TMPDIR = home
  try {
    if (!process.argv[2])
      await buildReviewSite(site, {
        demo: true,
        vite: true,
        fastapi: true,
        services: true,
        django: true,
        layers: true,
      })
  } finally {
    if (original === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = original
  }
  assert.equal(
    readFileSync(join(site, '.demo'), 'utf8'),
    'potty-review-demo-v1\n',
  )
  lab = await serveReview(site)
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: home, TMPDIR: home, PATH: process.env.PATH, LANG: 'C.UTF-8' },
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    ],
  })
  for (const mobile of [true, false]) {
    try {
      await scenario(browser, lab.origin, mobile)
    } catch (error) {
      failed.push(String(error))
    }
  }
  assert.deepEqual(failed, [])
  console.log('Verified mobile, tablet and keyboard review workflows')
} finally {
  await browser?.close()
  await lab?.close()
  rmSync(home, { recursive: true, force: true })
}
