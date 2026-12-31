// Real offline Linux and two PTYs in one Chromium worker. Only the fixed
// page, SDK worker and WASM assets may load, all from local memory.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { chromium, type Page } from 'playwright-core'
import { browserMemory } from './browser-memory.ts'
import { createFixture } from './fixture.mjs'
import {
  guestProgress,
  guestTrend,
  validateGuestRun,
  type GuestPhase,
} from './guest-soak-metrics.ts'
import { soakJobs, watchCoordinator } from './soak-jobs.ts'
import { settings, startMeasurement, summarize } from './soak.ts'

declare const GuestProbe: typeof import('./guest-soak-page.ts')

const repo = fileURLToPath(new URL('../', import.meta.url))
const git = (...args: string[]) =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()

async function install(page: Page) {
  const dist = join(repo, 'packages/session/dist')
  // Resolve the public exports to the same entry points shipped by pnpm pack.
  const bundle = buildSync({
    entryPoints: [join(repo, 'testbench/guest-soak-page.ts')],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'GuestProbe',
    write: false,
    alias: {
      '@potty/session': join(dist, 'index.mjs'),
      '@potty/session/guest': join(dist, 'guest.mjs'),
    },
  }).outputFiles[0]!.contents
  const files = new Map<string, { contentType: string; body: Buffer }>()
  files.set('/', {
    contentType: 'text/html',
    body: Buffer.from(
      '<!doctype html><meta charset="utf-8"><pre id="screen"></pre><script src="/probe.js"></script>',
    ),
  })
  files.set('/probe.js', {
    contentType: 'text/javascript',
    body: Buffer.from(bundle),
  })
  for (const name of ['worker.mjs', 'unkernel.wasm', 'ghostty.wasm'])
    files.set('/potty/' + name, {
      contentType: name.endsWith('wasm')
        ? 'application/wasm'
        : 'text/javascript',
      body: readFileSync(join(dist, 'guest', name)),
    })
  const origin = 'https://guest.invalid'
  const requested = new Set<string>()
  let unexpected = false
  await page.route('**/*', (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const file = files.get(url.pathname)
    if (
      !file ||
      url.origin !== origin ||
      url.search ||
      request.method() !== 'GET'
    ) {
      unexpected = true
      return route.abort()
    }
    requested.add(url.pathname)
    return route.fulfill(file)
  })
  await page.goto(origin)
  const hashes = Object.fromEntries(
    [...files].map(([path, file]) => [
      path,
      createHash('sha256').update(file.body).digest('hex'),
    ]),
  )
  return {
    hashes,
    verify() {
      assert(!unexpected, 'Unexpected guest resource request')
      assert.deepEqual(requested, new Set(files.keys()))
    },
  }
}

// Evaluation of a JSHandle has no implicit Playwright timeout. Close the
// disposable page if a worker wedges, including during startup or disposal.
async function bounded<T>(page: Page, work: () => Promise<T>, limit = 10000) {
  const timer = setTimeout(() => void page.close().catch(() => {}), limit)
  try {
    return await work()
  } finally {
    clearTimeout(timer)
  }
}

async function main() {
  const { seconds, cycles, devtools } = settings(process.argv.slice(2))
  const parallelJobs = soakJobs(process.env.POTTY_SOAK_JOBS)
  watchCoordinator(parallelJobs)
  assert(!devtools, 'The offline guest has no gateway recording modes')
  const revision = git('rev-parse', 'HEAD')
  const clean = () =>
    !git('status', '--porcelain') && git('rev-parse', 'HEAD') === revision
  const cleanAtStart = clean()
  const { directory, runId } = createFixture(repo)
  const resizeEvery = Math.min(seconds, 30)
  const browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: {
      HOME: join(directory, 'home'),
      TMPDIR: join(directory, 'tmp'),
      LANG: 'C.UTF-8',
      PATH: '/usr/bin:/bin',
    },
    args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND'],
  })
  const phases: GuestPhase[] = []
  let stage = 'opening',
    keys = 0,
    resizes = 0,
    workers = 0,
    screenChecks = 0,
    errors = 0
  let startedAtMs: number | undefined
  let elapsed = () => 0
  let assets: Record<string, string> | undefined
  function save(completed: boolean) {
    const file = completed ? 'guest-soak.json' : 'guest-soak-partial.json'
    const report = {
      workload: 'guest',
      parallelJobs,
      ...((parallelJobs ?? 1) > 1 ? { parallelRunId: runId } : {}),
      revision,
      clean: completed && cleanAtStart && clean(),
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      chromium: browser.version(),
      assets,
      seconds,
      cycles,
      resizeEvery,
      startedAtMs,
      elapsedMs: elapsed(),
      keys,
      resizes,
      screenChecks,
      workers,
      errors,
      phases,
      ...(completed
        ? {
            disposed: true,
            ...(seconds === 600 && cycles === 3
              ? { diagnostic: guestTrend(phases) }
              : {}),
          }
        : { interrupted: stage }),
    }
    if (completed) validateGuestRun(report)
    writeFileSync(
      join(directory, 'reports', file),
      JSON.stringify(report, null, 2) + '\n',
      { flag: 'wx', mode: 0o600 },
    )
    console.log('.potty-dev/' + runId + '/reports/' + file)
  }

  async function exercise() {
    async function phase(kind: string, cycle: number, duration = seconds) {
      const before = await check(kind === 'output')
      const previous = resizes
      const latencies: number[] = []
      const startMs = elapsed()
      const samples: (GuestPhase['samples'][number] & { load1: number })[] = []
      const measure = async () => {
        samples.push({
          atMs: elapsed(),
          load1: loadavg()[0]!,
          runnerKiB: process.memoryUsage.rss() / 1024,
          chromiumKiB: await browserMemory(cdp),
        })
      }
      let next = startMs
      while (elapsed() < startMs + duration * 1000) {
        if (elapsed() >= next) {
          await measure()
          next += 5000
        }
        const sent = elapsed()
        const ms = await bounded(page, async () => {
          await page.keyboard.press('x')
          return probe.evaluate((p, n) => p.ack(n), ++keys)
        })
        assert(Number.isFinite(ms) && ms >= 0, 'Invalid guest input latency')
        latencies.push(ms)
        if (keys % resizeEvery === 0) {
          const small = ++resizes % 2 === 1
          await bounded(page, () =>
            probe.evaluate(
              (p, size) => p.resize(size.cols, size.rows),
              small ? { cols: 64, rows: 18 } : { cols: 80, rows: 24 },
            ),
          )
        }
        await sleep(Math.max(0, sent + 500 - elapsed()))
      }
      await measure()
      const endMs = elapsed()
      const outputSnapshots = guestProgress(
        { keys, resizes, outputSnapshots: before.outputSnapshots },
        await check(),
        kind === 'output',
      )
      const guestMemory = await bounded(page, () =>
        probe.evaluate((p) => p.memory()),
      )
      return {
        kind,
        cycle,
        startMs,
        endMs,
        resizes: resizes - previous,
        outputSnapshots,
        latencyMs: summarize(latencies),
        samples,
        guestMemory,
      }
    }
    async function check(startOutput = false) {
      assert.equal(errors, 0, 'Browser errors')
      assert.equal(workers, 1, 'Guest worker changed')
      assert.equal(page.workers().length, 1, 'Lost guest worker')
      return bounded(page, () =>
        probe.evaluate((p, start) => p.check(start), startOutput),
      )
    }
    async function screens() {
      await bounded(page, () => probe.evaluate((p) => p.screens()))
      screenChecks++
    }
    const cdp = await browser.newBrowserCDPSession()
    const page = await browser.newPage({ serviceWorkers: 'block' })
    page.setDefaultTimeout(10000)
    page.on('pageerror', () => errors++)
    page.on('worker', () => workers++)
    const app = await install(page)
    assets = app.hashes
    const probe = await bounded(
      page,
      () => page.evaluateHandle(() => GuestProbe.start()),
      30000,
    )
    await screens()
    app.verify()
    const measurement = startMeasurement()
    startedAtMs = measurement.startedAtMs
    elapsed = measurement.elapsed
    stage = 'warmup'
    phases.push(await phase(stage, 0, Math.min(seconds, 15)))
    stage = 'control'
    phases.push(await phase(stage, 0))
    for (let cycle = 1; cycle <= cycles; cycle++) {
      stage = 'output'
      await bounded(page, () => probe.evaluate((p, n) => p.load(n), cycle))
      const output = await phase(stage, cycle)
      // Keep the measured window in a partial report if the writer never
      // drains. Only a successful drain supplies the final gap and count.
      phases.push(output)
      stage = 'drain'
      const progress = await bounded(page, () =>
        probe.evaluate((p, n) => p.drain(n), cycle),
      )
      Object.assign(output, progress)
      stage = 'recovery'
      phases.push(await phase(stage, cycle))
      await screens()
    }
    stage = 'disposal'
    await check()
    await Promise.all([
      page.workers()[0]!.waitForEvent('close', { timeout: 10000 }),
      bounded(page, () => probe.evaluate((p) => p.dispose())),
    ])
    await probe.dispose()
    assert.equal(page.workers().length, 0, 'Worker outlived disposal')
    assert.equal(workers, 1)
    assert.equal(errors, 0)
    app.verify()
  }
  try {
    await exercise()
    save(true)
  } catch (error) {
    save(false)
    throw error
  } finally {
    await browser.close()
  }
}
await main()
