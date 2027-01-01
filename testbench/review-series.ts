// Repeated starts in one trusted document. This intentionally forces
// collection between cycles, separately from the startup timing harness.
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { chromium, type Browser } from 'playwright-core'
import { serveReview } from '../packaging/review-server.mjs'
import { assertDisplays } from './preview-cleanup-state.ts'
import { diagnosticBrowser } from './soak-browser.ts'
import { profileBrowser } from './browser-memory.ts'

const { values } = parseArgs({
  options: {
    cycles: { type: 'string', default: '2' },
    'display-debugger': { type: 'string' },
    terminal: { type: 'boolean', default: false },
    grace: { type: 'string', default: '0' },
  },
})
const mode = values['display-debugger']
if (mode !== undefined && mode !== 'attached' && mode !== 'detached')
  throw Error('Use --display-debugger attached or detached')
assert.match(values.cycles, /^(?:[1-9]|[1-9][0-9]|100)$/)
assert.match(values.grace, /^(?:0|[1-9]\d?|[12]\d{2}|300)$/)
const root = 'dist/review'
assert.equal(readFileSync(root + '/.demo', 'utf8'), 'potty-review-demo-v1\n')
const { review, base, publicLayers } = JSON.parse(
  readFileSync(root + '/host/config.json', 'utf8'),
)
assert(review && base && publicLayers, 'Build the demo with --layers')
const home = mkdtempSync(join(tmpdir(), 'potty-review-series-'))
let site: Awaited<ReturnType<typeof serveReview>> | undefined
let browser: Browser | undefined
let diagnostic: Awaited<ReturnType<typeof diagnosticBrowser>> | undefined
try {
  // A diagnostic can run for many minutes. Hold a private copy so a demo
  // rebuild cannot replace bytes midway through the measurement.
  const source = mode ? join(home, 'site') : root
  if (mode) cpSync(root, source, { recursive: true })
  const lab = (site = await serveReview(source))
  if (mode) {
    diagnostic = await diagnosticBrowser(
      'default',
      home,
      {
        PATH: process.env.PATH!,
        HOME: home,
        TMPDIR: home,
        LANG: 'C.UTF-8',
      },
      mode,
    )
    browser = diagnostic.browser
  } else
    browser = await chromium.launch({
      executablePath: process.env.CHROME,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        TMPDIR: home,
        LANG: 'C.UTF-8',
      },
      args: [
        '--no-proxy-server',
        '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
      ],
    })
  const errors: string[] = []
  const responses: { path: string; status: number; bytes: number }[] = []
  const initial = browser.contexts().flatMap((c) => c.pages())
  const page = await browser.newPage()
  // The pipe launch requests a blank startup window. Close it before
  // measuring to exclude the additional renderer in both modes.
  for (const startup of initial) {
    assert.equal(startup.url(), 'about:blank')
    await startup.close()
  }
  const context = page.context()
  page.setDefaultTimeout(45000)
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('response', (response) => {
    const { origin, pathname } = new URL(response.url())
    if (origin === lab.origin && pathname.startsWith('/reviews/'))
      responses.push({
        path: pathname,
        status: response.status(),
        bytes: Number(response.headers()['content-length'] ?? 0),
      })
  })
  const action = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const open = async (id: string) => {
    responses.length = 0
    // Exclude the optional comparison metadata from transfer counts.
    await page.goto(
      lab.origin +
        '/?review=' +
        id +
        '&base=' +
        id +
        (values.terminal ? '&view=terminal' : ''),
    )
    await action('Start review').waitFor()
    assert.equal(page.workers().length, 0)
    assert(
      responses.some(
        (res) => res.path.endsWith(id + '.json') && res.status === 200,
      ),
    )
    const binary = responses.filter((res) => res.path.endsWith(id + '.bin'))
    const layer = responses.filter((res) => res.path.endsWith(id + '.layers'))
    assert.equal(layer.length, 1)
    assert(binary.length > 0 && binary.length <= 8)
    const sum = (rows: typeof responses) =>
      rows.reduce((n, x) => n + x.bytes, 0)
    return {
      binary: sum(binary),
      index: sum(layer),
      total: sum(responses),
      responses: binary.map((res) => res.status),
    }
  }
  const cold = await open(review)
  assert.deepEqual(cold.responses, [200])
  assert(cold.binary > 0 && cold.index > 0)
  const next = await open(base)
  assert.ok(next.responses.every((status) => status === 206))
  assert.ok(
    next.binary + next.index < cold.binary / 2,
    'Expected substantial application file reuse',
  )
  await page.route('**/reviews/' + review + '.layers', (r) =>
    r.fulfill({ status: 200, body: 'invalid' }),
  )
  const fallback = await open(review)
  assert.deepEqual(fallback.responses, [200])
  assert.equal(fallback.binary, cold.binary)
  await page.unrouteAll({ behavior: 'wait' })
  const cached = await open(review)
  assert.ok(cached.responses.every((status) => status === 206))
  const main = await browser.newBrowserCDPSession()
  const client = await context.newCDPSession(page)
  const targets = async () =>
    (await main.send('Target.getTargets')).targetInfos.filter(
      (t) => t.type === 'service_worker',
    )
  async function released() {
    if (mode !== 'detached') return assertDisplays(context, [])
    const limit = performance.now() + 3000
    while ((await targets()).length && performance.now() < limit)
      await delay(50)
    assert.equal((await targets()).length, 0, 'Detached display still running')
  }
  const sample = async () => {
    await delay(500)
    const snapshot = await profileBrowser(main, client).catch(async () => {
      await delay(100)
      return profileBrowser(main, client)
    })
    const { processInfo } = await main.send('SystemInfo.getProcessInfo')
    return {
      ...snapshot,
      rendererProcesses: processInfo.filter(
        (row) => row.type.toLowerCase() === 'renderer',
      ).length,
      serviceWorkerTargets: diagnostic
        ? (await targets()).length
        : context.serviceWorkers().length,
    }
  }
  const baseline = await sample()
  const cycles = []
  const primary = page.getByTestId('primary')
  const app = primary.frameLocator('iframe').frameLocator('iframe')
  for (let i = 0; i < Number(values.cycles); i++) {
    await action('Start review').click()
    if (values.terminal) {
      await primary.locator('.shell textarea').waitFor({ state: 'attached' })
      assert.equal(await page.locator('iframe').count(), 0)
    } else await app.getByText('Call Ana').waitFor()
    assert.equal(page.workers().length, 1)
    if (mode === 'detached' && !values.terminal) {
      const active = await targets()
      assert.equal(active.length, 1, 'Expected a running display')
      assert.equal(
        active[0]!.attached,
        false,
        'Debugger attached to control display',
      )
      assert.equal(context.serviceWorkers().length, 0)
    }
    await action('Files').click()
    await primary.getByLabel('File contents').waitFor()
    await action('Terminal').click()
    await action('Stop').click()
    await action('Stop review').click()
    await action('Start review').waitFor()
    assert.equal(page.workers().length, 0)
    assert.equal(await page.locator('iframe').count(), 0)
    await released()
    const profile = await sample()
    console.error(
      'Cycle',
      i + 1,
      profile.after.chromiumKiB.renderer,
      'KiB',
      profile.rendererProcesses,
      'renderers',
      profile.serviceWorkerTargets,
      'display targets',
    )
    cycles.push(profile)
  }
  const grace = Number(values.grace)
  let idle
  if (grace) {
    await delay(grace * 1000)
    await released()
    idle = await sample()
  }
  assert.deepEqual(errors, [])
  console.log(
    JSON.stringify({
      version: 1,
      settings: values,
      chromium: browser.version(),
      cold,
      next,
      fallback,
      cached,
      baseline,
      cycles,
      idle,
    }),
  )
} finally {
  if (diagnostic) await diagnostic.close()
  else await browser?.close()
  await site?.close()
  rmSync(home, { force: true, recursive: true })
}
