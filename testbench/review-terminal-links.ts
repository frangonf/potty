// Real GPU-independent canvas, guest PTY and preview via published SDK
// entries. The generated site and Chromium home belong to this run only.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, lstatSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { buildReviewSite } from '../packaging/review-site.mjs'
import { serveReview } from '../packaging/review-server.mjs'
import { outputDirectory } from './fixture.mjs'

outputDirectory()
assert.ok(lstatSync('.potty-dev').isDirectory())
const work = mkdtempSync(resolve('.potty-dev', 'review-terminal-'))
const previous = process.env.TMPDIR
const site = join(work, 'site')
const api = 'http://localhost:3000/api/notes'
const vite = 'http://127.0.0.1:5173'
let browser: Browser | undefined
let lab: Awaited<ReturnType<typeof serveReview>> | undefined
try {
  process.env.TMPDIR = work
  await buildReviewSite(site, { demo: true, pack: true, vite: true })
  lab = await serveReview(site)
  const { origin } = lab
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: work, TMPDIR: work, PATH: process.env.PATH, LANG: 'C.UTF-8' },
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    ],
  })
  for (const mobile of [false, true]) {
    const context = await browser.newContext({
      isMobile: mobile,
      hasTouch: mobile,
      viewport: mobile
        ? { width: 412, height: 860 }
        : { width: 1400, height: 940 },
    })
    const errors: string[] = []
    context.on('weberror', (e) => errors.push(e.error().message))
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (
        url.origin === origin ||
        (url.protocol === 'http:' &&
          /^[a-f0-9-]{36}\.localhost$/.test(url.hostname) &&
          url.port === new URL(origin).port)
      )
        return route.continue()
      errors.push('Blocked request ' + url.origin)
      return route.abort()
    })
    context.on('request', (req) => {
      const url = new URL(req.url())
      if (!['http:', 'https:'].includes(url.protocol)) return
      if (
        url.origin !== origin &&
        !(
          url.hostname.endsWith('.localhost') &&
          url.port === new URL(origin).port
        )
      )
        errors.push('Unexpected request ' + url.origin)
    })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true })
    const root = page.getByTestId('primary')
    const app = root.frameLocator('iframe').frameLocator('iframe')
    const picker = root.getByLabel('Preview service')
    const canvas = root.locator('.shell canvas')
    const screen = root.getByLabel('Terminal screen', { exact: true })
    async function enter(text: string) {
      await root.locator('.shell textarea').focus()
      await page.keyboard.insertText(text)
      await page.keyboard.press('Enter')
    }
    async function print(value: string) {
      await enter("printf '%s\\n' '" + value + "'")
      await screen.evaluate(async (node, value) => {
        for (let i = 0; i < 200; i++) {
          if (
            node.textContent?.split('\n').some((line) => line.trim() === value)
          )
            return
          await new Promise((resolve) => setTimeout(resolve, 30))
        }
        throw Error('Missing terminal output ' + node.textContent)
      }, value)
    }
    async function point(value: string) {
      // Select by rendered cell location in the synthetic, ASCII-only PTY.
      const lines = (await screen.textContent())!.split('\n')
      const row = lines.findLastIndex((line) => line.trim() === value)
      assert.ok(row >= 0)
      const width = await canvas.evaluate(
        (node) =>
          (node as HTMLCanvasElement).getContext('2d')!.measureText('M').width,
      )
      return { x: Math.round(width * 5.5), y: row * 23 + 10 }
    }
    try {
      await page.goto(origin)
      if (!mobile) await button('Live edits').click()
      await button('Start review').click()
      await app.getByText('Call Ana').waitFor({ timeout: 150000 })
      if (mobile) await button('Workbench').tap()
      const denied = 'http://localhost:8080/x'
      await print(denied)
      assert.equal(await root.locator('.shell-links button').count(), 0)
      await canvas.click({ position: await point(denied) })
      assert.equal(await picker.inputValue(), '')
      await print(api)
      const chip = button(':3000/api/notes')
      await chip.waitFor()
      assert.equal(await picker.inputValue(), '')
      const position = await point(api)
      if (mobile) await canvas.tap({ position })
      else {
        await canvas.hover({ position })
        assert.equal(
          await canvas.getAttribute('title'),
          'Open guest api on :3000/api/notes',
        )
        await canvas.click({ position })
      }
      await app
        .getByText(/"server":/)
        .first()
        .waitFor()
      assert.equal(await picker.inputValue(), 'api')
      assert.equal(
        await root.locator('.display .path').innerText(),
        '/api/notes',
      )
      if (!mobile) {
        await print(vite)
        await button(':5173/').waitFor()
        await canvas.click({ position: await point(vite) })
        await app.getByText('Call Ana').waitFor()
        assert.equal(await picker.inputValue(), 'vite')
        const note = app.getByLabel('Note')
        await note.fill('Keep this value')
        await enter("sed -i 's/Field notes/Through the terminal/' Card.jsx")
        await app
          .getByRole('heading', { name: 'Through the terminal' })
          .waitFor({ timeout: 30000 })
        assert.equal(await note.inputValue(), 'Keep this value')
        // Start from the shell where the edit was typed. Programmatic
        // button focus would conceal a keyboard trap in the terminal.
        const input = root.locator('.shell textarea')
        const focused = (node: Element) => node === document.activeElement
        assert.ok(await input.evaluate(focused))
        assert.equal(
          await root
            .locator('.potty-terminal')
            .evaluate((node) => getComputedStyle(node).outlineStyle),
          'solid',
        )
        await page.keyboard.press('Control+Shift+F2')
        await page.keyboard.press('Tab')
        assert.ok(await chip.evaluate(focused))
        await page.keyboard.press('Enter')
        await app
          .getByText(/"server":/)
          .first()
          .waitFor()
        await page.keyboard.press('Shift+Tab')
        assert.ok(await input.evaluate(focused))
        await page.keyboard.press('Tab')
        assert.ok(await input.evaluate(focused))
        await page.keyboard.press('Control+Shift+F2')
        await page.keyboard.press('Shift+Tab')
        assert.ok(await button('Ports').evaluate(focused))
        const stop = button('Stop')
        for (let n = 0; n < 16 && !(await stop.evaluate(focused)); n++)
          await page.keyboard.press('Shift+Tab')
        assert.ok(await stop.evaluate(focused))
        await page.keyboard.press('Enter')
        await button('Stop review').waitFor()
        await page.keyboard.press('Escape')
        await button('Stop review').waitFor({ state: 'hidden' })
      }
      assert.equal(page.url(), origin + '/')
      assert.equal(context.pages().length, 1)
      assert.equal(page.workers().length, 1)
      assert.deepEqual(errors, [])
      console.log(
        mobile
          ? 'Mobile tap opened a guest endpoint'
          : 'Canvas links, keyboard controls, direct Vite and live edit verified',
      )
    } catch (error) {
      console.error(
        await screen.textContent({ timeout: 1000 }).catch(() => 'No terminal'),
        errors,
      )
      throw error
    } finally {
      await context.close()
    }
  }
} finally {
  await browser?.close()
  await lab?.close()
  if (previous === undefined) delete process.env.TMPDIR
  else process.env.TMPDIR = previous
  rmSync(work, { force: true, recursive: true })
}
