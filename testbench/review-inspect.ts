// An application with invalid code should still be diagnosable in the
// workspace. Only the trusted host can select this startup behavior.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright-core'
import { encodeReview } from '../packages/protocol/src/review.ts'
import { serveReview } from '../packaging/review-server.mjs'
import { assertDisplays } from './preview-cleanup-state.ts'
import { outputDirectory } from './fixture.mjs'

const command = (name: string, port: number, dependsOn: string[] = []) => ({
  port,
  argv: ['/usr/local/bin/node', name + '.js'],
  health: '/',
  paths: ['/' + name],
  dependsOn,
})
const good =
  "require('node:http').createServer((req,res)=>res.end('Running on port ' + process.env.PORT)).listen(Number(process.env.PORT),'127.0.0.1')"
const bad = "throw Error('Missing demonstration setting')"
function build(prepared: boolean) {
  return Buffer.from(
    encodeReview(
      {
        version: 1,
        runtime: 'node',
        memoryMiB: 384,
        services: prepared
          ? { api: command('api', 3000) }
          : {
              api: command('api', 3000),
              reports: command('reports', 3001, ['api']),
              other: command('other', 3002),
            },
        preview: { service: 'api', layout: 'app' },
        editable: ['api.js'],
      },
      [
        {
          path: 'dist/index.html',
          bytes: Buffer.from('<main>Application</main>'),
        },
        { path: 'server/api.js', bytes: Buffer.from(bad) },
        { path: 'server/other.js', bytes: Buffer.from(good) },
        { path: 'server/reports.js', bytes: Buffer.from(good) },
      ],
    ),
  )
}

const lab = await serveReview('dist/review')
const home = mkdtempSync(join(tmpdir(), 'review-inspect-'))
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  env: { HOME: home, TMPDIR: home, PATH: process.env.PATH, LANG: 'C.UTF-8' },
  args: [
    '--no-proxy-server',
    '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
  ],
})
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 840 } })
  page.setDefaultTimeout(50000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    if (url.origin === lab.origin || url.hostname.endsWith('.localhost'))
      return route.continue()
    errors.push('Unexpected request outside the demo')
    return route.abort()
  })
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const click = (name: string) => button(name).click()
  const main = page.getByTestId('primary')
  const view = main.frameLocator('iframe').frameLocator('iframe')
  const editor = main.getByRole('textbox', { name: 'File contents' })
  const reports = '.potty-dev/review'
  outputDirectory()
  mkdirSync(reports, { recursive: true })
  for (const prepared of [false, true]) {
    console.log('Inspecting ' + (prepared ? 'prepared' : 'cold') + ' launch')
    await page.goto(lab.origin)
    await click('Open review')
    await page.getByLabel('Review file', { exact: true }).setInputFiles({
      name: 'broken.potty',
      mimeType: 'application/octet-stream',
      buffer: build(prepared),
    })
    await page.getByRole('heading', { name: 'broken.potty' }).waitFor()
    if (prepared) {
      await click('Prepare Linux')
      await page.getByText('Linux ready', { exact: true }).waitFor()
    }
    await click('Start review')
    await button('Restart api').waitFor()
    assert.equal(page.workers().length, 1)
    const worker = page.workers()[0]!
    assert(await button('Connect').isDisabled())
    assert(await button('Open api').isDisabled())
    assert.equal(await main.locator('iframe').count(), 0)
    if (!prepared) {
      await main.getByText('Waiting for api', { exact: true }).waitFor()
      assert(await button('Restart reports').isDisabled())
      assert(await button('Open other').isEnabled())
      await page.screenshot({ path: join(reports, 'inspect-startup.png') })
      await click('Open other')
      await view.getByText('Running on port 3002').waitFor()
    }
    await click('Logs for api')
    await main
      .getByLabel('Service output')
      .filter({ hasText: 'Missing demonstration setting' })
      .waitFor()
    await click('Files')
    await main.getByText('Guest file', { exact: true }).waitFor()
    assert.equal(await editor.inputValue(), bad)
    // Hold readiness long enough to press Escape during the restart.
    await editor.fill('setTimeout(() => {' + good + '}, 2000)')
    await click('Save file')
    await main.getByText('Saved api.js', { exact: true }).waitFor()
    await click('Ports')
    await click('Restart api')
    const progress = page.getByRole('dialog', { name: 'Restarting api' })
    await progress.waitFor()
    // Chromium ignores preventDefault() on a repeated close request.
    for (let i = 0; i < 4; i++) await page.keyboard.press('Escape')
    assert(await progress.isVisible(), 'Escape hid a running restart')
    await progress.waitFor({ state: 'detached' })
    await main
      .locator('.ports article')
      .filter({ hasText: ':3000' })
      .getByText('Listening', { exact: true })
      .waitFor()
    if (!prepared) {
      assert(await button('Connect').isDisabled())
      assert(await button('Restart reports').isEnabled())
      await click('Restart reports')
      await main
        .locator('.ports article')
        .filter({ hasText: ':3001' })
        .getByText('Listening', { exact: true })
        .waitFor()
      await click('Open reports')
      await view.getByText('Running on port 3001').waitFor()
    }
    assert(await button('Connect').isEnabled())
    await click('Open api')
    await view.getByText('Running on port 3000').waitFor()
    assert.equal(page.workers()[0], worker)
    await click('Reset')
    await click('Reset environment')
    await button('Restart api').waitFor()
    await main.getByText('Unavailable', { exact: true }).first().waitFor()
    assert(await button('Open api').isDisabled())
    await click('Files')
    await main.getByText('Guest file', { exact: true }).waitFor()
    assert.equal(await editor.inputValue(), bad)
    await click('Stop')
    await click('Stop review')
    await button('Start review').waitFor()
    await assertDisplays(page.context(), [])
    assert.equal(page.workers().length, 0)
  }
  assert.deepEqual(errors, [])
  console.log(
    'Repaired failed cold and prepared starts, honored dependencies and recovered original files on reset',
  )
} catch (error) {
  const page = browser.contexts()[0]?.pages()[0]
  if (page) console.error((await page.locator('body').innerText()).slice(-1050))
  throw error
} finally {
  await browser.close()
  await lab.close()
  rmSync(home, { recursive: true, force: true })
}
