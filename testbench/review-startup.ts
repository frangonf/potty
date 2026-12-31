// End-to-end timing for the synthetic Field notes review, including the
// isolated display and SQLite. Use a fresh browser for each cold trial.
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import {
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  chromium,
  type Browser,
  type CDPSession,
  type FrameLocator,
  type Page,
  type Worker,
} from 'playwright-core'
import { serveReview } from '../packaging/review-server.mjs'
import { assertDisplays } from './preview-cleanup-state.ts'
import { browserMemory } from './browser-memory.ts'
import {
  options,
  phaseBytes,
  round,
  summarize,
  traffic,
} from './review-performance-tools.ts'

const settings = options(process.argv.slice(2))
const runtime = settings.runtime
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
function fixtures(root: string) {
  assert.equal(
    readFileSync(join(root, '.demo'), 'utf8'),
    'potty-review-demo-v1\n',
  )
  const host = join(root, 'host')
  const config = read(join(host, 'config.json'))
  assert.equal(config.origin, 'https://owner.invalid')
  assert.equal(config.preview, 'https://{slot}.preview.invalid')
  assert(
    !config.gateway &&
      (!config.relay || config.relay === 'https://relay.invalid'),
  )
  const disk = config[runtime]
  assert(disk, 'Rebuild the demo with --' + runtime)
  function review(id: string, pr: number) {
    assert.match(id, /^[a-f0-9]{64}$/)
    const file = join(host, 'reviews', id)
    const metadata = read(file + '.json')
    assert.equal(metadata.repository, 'examples/field-notes')
    assert.equal(metadata.pr, pr)
    assert.equal(metadata.visibility, 'public')
    assert.equal(hash('sha256', readFileSync(file + '.bin')), metadata.digest)
    assert(
      metadata.expiresAt > Date.now(),
      'Rebuild the expired synthetic demo',
    )
    return { id, pr, digest: metadata.digest as string }
  }
  const first =
    runtime === 'fastapi'
      ? review(config.examples[1].id, 259)
      : review(config.review, 258)
  const next = runtime === 'fastapi' ? null : review(config.base, 257)
  if (next) assert.notEqual(first.digest, next.digest)
  return {
    first,
    next,
    image: {
      sha256: disk.sha256,
      bytes: disk.bytes,
      prefetchRanges: disk.prefetch.length,
      packBytes:
        disk.template?.bytes ??
        disk.segments?.parts.reduce(
          (sum: number, p: { bytes: number }) => sum + p.bytes,
          0,
        ) ??
        0,
    },
  }
}
type Fixtures = ReturnType<typeof fixtures>
type Traffic = ReturnType<typeof traffic>

const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true })
const app = (page: Page, id = 'primary') =>
  page.getByTestId(id).frameLocator('iframe').frameLocator('iframe')

// A host click and a child frame's performance.now() have different time
// origins. Translate them before subtraction and keep Playwright polling
// outside the elapsed time. No guest or SDK lifecycle hooks are needed.
async function click(page: Page, name: string) {
  const target = button(page, name)
  await target.evaluate((element) =>
    element.addEventListener('click', () => performance.mark('review-click'), {
      capture: true,
      once: true,
    }),
  )
  await target.click()
  return page.evaluate(
    () => performance.getEntriesByName('review-click').at(-1)!.startTime,
  )
}
async function instrument(page: Page) {
  await page.addInitScript(() => {
    if (window === window.top) return
    const observer = new MutationObserver(() => {
      const note = document.querySelector('ul li:nth-child(3)')
      if (note?.textContent !== 'Call Ana') return
      observer.disconnect()
      // Wait until a visible row has had a paint opportunity.
      function painted() {
        if (!note!.isConnected) return
        if (
          !note!.checkVisibility({
            opacityProperty: true,
            visibilityProperty: true,
          })
        ) {
          requestAnimationFrame(painted)
          return
        }
        performance.mark('review-data')
      }
      requestAnimationFrame(() => requestAnimationFrame(painted))
    })
    observer.observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
    })
  })
}
async function visible(page: Page, view: FrameLocator, clicked: number) {
  const row = view
    .locator('ul li:nth-child(3):last-child')
    .filter({ hasText: 'Call Ana' })
  await row.waitFor()
  const at = await row.evaluate(async () => {
    for (let i = 0; i < 120; i++) {
      const mark = performance.getEntriesByName('review-data')[0]
      if (mark) return performance.timeOrigin + mark.startTime
      await new Promise(requestAnimationFrame)
    }
    throw Error('Missing first-data measurement')
  })
  const sinceNavigation =
    at - (await page.evaluate(() => performance.timeOrigin))
  assert(sinceNavigation >= clicked, 'Observed a stale review')
  const footer = await view.locator('footer').innerText()
  assert.match(
    footer,
    runtime === 'vite' ? /Vite/ : runtime === 'fastapi' ? /Python/ : /Node/,
  )
  return {
    navigationMs: round(sinceNavigation),
    actionMs: round(sinceNavigation - clicked),
  }
}

async function requests(view: FrameLocator, count: number) {
  return view.locator('main').evaluate(async (_, n) => {
    const times = []
    for (let i = 0; i < n; i++) {
      const start = performance.now()
      const response = await fetch('/api/notes', {
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
      })
      const data = await response.json()
      times.push(performance.now() - start)
      if (
        !response.ok ||
        data.notes?.length !== 3 ||
        data.notes[2]?.text !== 'Call Ana'
      )
        throw Error('Unexpected SQLite response')
    }
    return times
  }, count)
}

async function memory(cdp: CDPSession) {
  // A transient renderer may exit between the CDP and ps samples.
  return browserMemory(cdp).catch(async () => {
    await sleep(50)
    return browserMemory(cdp)
  })
}

async function phases(page: Page, worker: Worker, clicked: number) {
  const start = clicked + (await page.evaluate(() => performance.timeOrigin))
  const marks = await worker.evaluate(() => {
    const prefix = 'potty:review:'
    return performance
      .getEntriesByType('mark')
      .filter((mark) => mark.name.startsWith(prefix))
      .map((mark) => ({
        name: mark.name.slice(prefix.length),
        at: performance.timeOrigin + mark.startTime,
      }))
  })
  const results: Record<string, number> = {}
  for (const { name, at } of marks) {
    if (at >= start) results[name] = round(at - start)
  }
  assert('attach' in results)
  if ('restore' in results) {
    assert.deepEqual(Object.keys(results), ['restore', 'attach'])
  } else if (settings.prepared) {
    assert.deepEqual(Object.keys(results), [
      'install',
      'services',
      'snapshot',
      'attach',
    ])
  } else {
    assert.deepEqual(Object.keys(results), [
      'assets',
      'kernel',
      'install',
      'services',
      'snapshot',
      'attach',
    ])
  }
  return results
}

async function preheat(page: Page, second = false) {
  if (!settings.prepared) return null
  const started = await click(page, second ? 'Prepare next' : 'Prepare Linux')
  await page.getByText('Linux ready', { exact: true }).waitFor()
  const at = await page.evaluate(() => performance.now())
  assert.equal(page.workers().length, second ? 2 : 1)
  if (!second) assert.equal(await page.locator('iframe').count(), 0)
  return round(at - started)
}

async function exercise(page: Page, cdp: CDPSession, link: Traffic) {
  const primary = app(page)
  const marker = 'This row must disappear on reset'
  await primary.getByLabel('Note').fill(marker)
  await primary.getByRole('button', { name: 'Add' }).click()
  const changed = primary.getByText(marker, { exact: true })
  await changed.waitFor()
  await button(page, 'Reset').click()
  const before = link.snapshot()
  const confirm = await click(page, 'Reset environment')
  await changed.waitFor({ state: 'hidden' })
  const result = await visible(page, primary, confirm)
  const restored = await phases(page, page.workers()[0]!, confirm)
  const reset = {
    milestonesMs: restored,
    restoreAndReadinessMs: round(restored.attach! - restored.restore!),
    confirmToDataMs: result.actionMs,
    bytes: phaseBytes(before, link.snapshot()),
    chromiumKiB: await memory(cdp),
  }
  const views = [primary]
  let fork = null
  if (settings.concurrent) {
    const owner = page.workers()[0]!
    const preparationMs = await preheat(page, true)
    const from = link.snapshot()
    const clicked = await click(page, 'Fork')
    const second = app(page, 'secondary')
    views.push(second)
    const result = await visible(page, second, clicked)
    assert.equal(page.workers().length, 2)
    fork = {
      preparationMs,
      milestonesMs: await phases(
        page,
        page.workers().find((worker) => worker !== owner)!,
        clicked,
      ),
      clickToDataMs: result.actionMs,
      bytes: phaseBytes(from, link.snapshot()),
      chromiumKiB: await memory(cdp),
      parallelApiMs: await Promise.all(
        views.map(async (v) => summarize(await requests(v, 20))),
      ),
    }
  }
  const soak = []
  if (settings.soakSeconds) {
    const start = performance.now()
    const until = start + settings.soakSeconds * 1000
    do {
      const data = await Promise.all(
        views.map(async (v) => (await requests(v, 1))[0]!),
      )
      assert.equal(page.workers().length, views.length)
      soak.push({
        elapsedMs: round(performance.now() - start),
        apiMs: data.map(round),
        chromiumKiB: await memory(cdp),
      })
      const remaining = until - performance.now()
      if (remaining <= 0) break
      await sleep(Math.min(5000, Math.ceil(remaining)))
    } while (true)
  }
  if (fork) {
    await button(page, 'Close comparison').click()
    await button(page, 'Close second review').click()
    await page.getByTestId('secondary').waitFor({ state: 'detached' })
    assert.equal(page.workers().length, 1)
  }
  return { reset, fork, soak }
}

async function trial(root: string, home: string, source: Fixtures) {
  const link = traffic(settings)
  const lab = await serveReview(root, { shape: link.shape })
  let browser: Browser | undefined
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROME,
      env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
      args: [
        '--no-proxy-server',
        '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
      ],
    })
    const context = await browser.newContext({
      viewport: { width: 1440, height: 920 },
    })
    context.setDefaultTimeout(180000)
    const errors: string[] = []
    context.on('weberror', (event) => errors.push(event.error().message))
    context.on('request', (req) => {
      const url = new URL(req.url())
      if (
        ['http:', 'https:'].includes(url.protocol) &&
        url.origin !== lab.origin &&
        !(
          url.protocol === 'http:' &&
          /^[a-f0-9-]{36}\.localhost$/.test(url.hostname) &&
          url.port === new URL(lab.origin).port
        )
      )
        errors.push('Unexpected request origin')
    })
    const page = await context.newPage()
    if (process.env.POTTY_TRACE === '1') {
      page.on('console', (message) =>
        console.error(message.type(), message.text().slice(0, 200)),
      )
      page.on('pageerror', (error) => console.error(error.message))
      page.on('requestfailed', (request) =>
        console.error('Request failed', new URL(request.url()).pathname),
      )
    }
    const cdp = await browser.newBrowserCDPSession()
    await instrument(page)
    const baselineKiB = await memory(cdp)
    async function run(source: Fixtures['first'], cold: boolean) {
      const initial = link.snapshot()
      await page.goto(lab.origin + '/?review=' + source.id)
      await button(page, 'Start review').waitFor()
      assert.equal(page.workers().length, 0)
      assert.match(
        await page.locator('h1').innerText(),
        new RegExp('#' + source.pr + '$'),
      )
      if (runtime === 'vite') await button(page, 'Live edits').click()
      const preparationMs = await preheat(page)
      const launch = link.snapshot()
      const clicked = await click(page, 'Start review')
      const data = await visible(page, app(page), clicked)
      const loaded = link.snapshot()
      assert.equal(page.workers().length, 1)
      const milestonesMs = await phases(page, page.workers()[0]!, clicked)
      const readyKiB = await memory(cdp)
      const bytes = phaseBytes(initial, loaded)
      if (cold)
        assert(
          bytes.kernel > 0 && bytes.range + bytes.pack > 0,
          'Expected a cold runtime transfer',
        )
      assert(bytes.artifact > 0, 'Expected the immutable review to load')
      const apiMs = summarize(await requests(app(page), 40))
      const details = cold ? await exercise(page, cdp, link) : null
      await button(page, 'Stop').click()
      const stop = await click(page, 'Stop review')
      await button(page, 'Start review').waitFor()
      const stopToLaunchMs = round(
        (await page.evaluate(() => performance.now())) - stop,
      )
      assert.equal(page.workers().length, 0)
      assert.equal(await page.locator('iframe').count(), 0)
      await assertDisplays(context, [])
      assert.deepEqual(errors, [])
      await sleep(500)
      const stoppedKiB = await memory(cdp)
      const cacheEntries = await page.evaluate(async () => {
        const name = 'potty-runtime-v1'
        return (await caches.has(name))
          ? (await (await caches.open(name)).keys()).length
          : 0
      })
      return {
        milestonesMs,
        preparationMs,
        navigationToClickMs: round(clicked),
        clickToDataMs: data.actionMs,
        navigationToDataMs: data.navigationMs,
        bytes,
        bytesBeforeClick: phaseBytes(initial, launch),
        apiMs,
        readyKiB,
        details,
        disposal: {
          stopToLaunchMs,
          stoppedKiB,
          cacheEntries,
          guestWorkers: page.workers().length,
          activeDisplays: 0,
          serviceWorkerTargets: context.serviceWorkers().length,
        },
      }
    }
    const cold = await run(source.first, true)
    const cached = await run(source.first, false)
    const nextReview = source.next ? await run(source.next, false) : null
    await context.close()
    return {
      chromium: browser.version(),
      baselineKiB,
      cold,
      cached,
      nextReview,
    }
  } finally {
    await browser?.close()
    await lab.close()
  }
}

async function main() {
  mkdirSync('.potty-dev', { recursive: true })
  assert(lstatSync('.potty-dev').isDirectory())
  const work = mkdtempSync(resolve('.potty-dev', 'review-startup-'))
  const previous = process.env.TMPDIR
  try {
    process.env.TMPDIR = work
    const root = join(work, 'site')
    cpSync('dist/review', root, {
      recursive: true,
      filter(path) {
        const entry = lstatSync(path)
        assert(
          entry.isFile() || entry.isDirectory(),
          'Expected regular demo files',
        )
        return true
      },
    })
    const source = fixtures(root)
    const trials: Awaited<ReturnType<typeof trial>>[] = []
    for (let i = 0; i < settings.trials; i++) {
      const home = mkdtempSync(join(work, 'browser-'))
      trials.push(await trial(root, home, source))
    }
    const median = (select: (t: (typeof trials)[number]) => number) =>
      summarize(trials.map(select)).median
    const medianMs = {
      coldPreparation: settings.prepared
        ? median((t) => t.cold.preparationMs!)
        : null,
      cachedPreparation: settings.prepared
        ? median((t) => t.cached.preparationMs!)
        : null,
      coldClickToData: median((t) => t.cold.clickToDataMs),
      coldNavigationToData: median((t) => t.cold.navigationToDataMs),
      cachedClickToData: median((t) => t.cached.clickToDataMs),
      nextReviewClickToData: source.next
        ? median((t) => t.nextReview!.clickToDataMs)
        : null,
      restoreAndReadiness: median(
        (t) => t.cold.details!.reset.restoreAndReadinessMs,
      ),
      resetConfirmToData: median((t) => t.cold.details!.reset.confirmToDataMs),
      forkClickToData: settings.concurrent
        ? median((t) => t.cold.details!.fork!.clickToDataMs)
        : null,
      coldApiP95: median((t) => t.cold.apiMs.p95),
    }
    console.log(
      JSON.stringify({ version: 1, settings, source, medianMs, trials }),
    )
  } finally {
    if (previous === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previous
    rmSync(work, { recursive: true, force: true })
  }
}
await main()
