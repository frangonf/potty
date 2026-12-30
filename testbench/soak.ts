import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadavg } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium, type CDPSession } from 'playwright-core'
import { serveWeb } from '../dist/runtime/apps/web/server.mjs'
import host from '../dist/runtime/packages/sidecar/host.cjs'
import type { Manager } from '../packages/sidecar/src/types.ts'
import { stats } from '../packages/sidecar/probes/throughput.mjs'
import { countResponses, diagnosticBrowser } from './soak-browser.ts'
import { soakJobs, watchCoordinator } from './soak-jobs.ts'
import { watchOutput } from './soak-output.ts'
import { browserMemory, memory } from './browser-memory.ts'
import { createFixture } from './fixture.mjs'

// A duplicate can leave both the expected reply and its successor visible.
export const lastReply = /(?:^|\n)ACK-(\d+)!\s*$/

// A frame can combine several replies. Stop on the first invalid byte so a
// queued x cannot replace the failure with the expected final count. The
// empty delimiter makes Bash report a NUL instead of silently skipping it.
export const keyReader =
  'i=0; echo READY-$$; while IFS= read -rsn1 -d "" key; do [[ "$key" == x ]] || { printf \'\\nACK-0!\\n\'; exit 1; }; printf \'\\nACK-%d!\\n\' "$((++i))"; done'

export function phaseOutput(kind: string, now = () => performance.now()) {
  const watch = kind === 'output' ? watchOutput(now()) : undefined
  let outputSnapshots = 0
  return {
    frame() {
      if (watch) watch.frame(now())
      else outputSnapshots++
    },
    finish() {
      return watch?.finish(now()) ?? { outputSnapshots }
    },
  }
}

export function settings(args: string[], jobs?: string) {
  const parallelJobs = soakJobs(jobs)
  const { values } = parseArgs({
    args,
    options: {
      seconds: { type: 'string', default: '60' },
      cycles: { type: 'string', default: '3' },
      devtools: { type: 'string' },
    },
  })
  const seconds = Number(values.seconds),
    cycles = Number(values.cycles)
  assert(
    Number.isInteger(seconds) && seconds >= 2 && seconds <= 3600,
    'Expected 2–3600 seconds',
  )
  assert(
    Number.isInteger(cycles) && cycles >= 1 && cycles <= 10,
    'Expected 1–10 cycles',
  )
  const { devtools } = values
  assert(
    devtools === undefined ||
      devtools === 'default' ||
      devtools === 'bounded' ||
      devtools === 'off',
    'Expected --devtools default, bounded or off',
  )
  return {
    seconds,
    cycles,
    ...(parallelJobs === undefined ? {} : { parallelJobs }),
    ...(devtools
      ? { devtools: devtools as 'default' | 'bounded' | 'off' }
      : {}),
  }
}

// Wall and elapsed times must share the same origin after fixture setup.
export function startMeasurement(
  clock: Pick<Performance, 'timeOrigin' | 'now'> = performance,
) {
  const nowMs = () => Math.round(clock.timeOrigin + clock.now())
  const startedAtMs = nowMs()
  return { startedAtMs, elapsed: () => nowMs() - startedAtMs }
}

export function summarize(values: number[]) {
  return {
    ...stats(values),
    first120p95: stats(values.slice(0, 120)).p95,
    last120p95: stats(values.slice(-120)).p95,
  }
}

async function sample(cdp: CDPSession, manager: number, workers: number[]) {
  const chromiumKiB = await browserMemory(cdp)
  const browser = Object.values(chromiumKiB).reduce((sum, rss) => sum + rss, 0)
  const [broker, ...children] = memory([manager, ...workers])
  assert(
    broker && children.every((row) => row.parent === manager),
    'Unexpected worker parent',
  )
  return {
    chromiumKiB,
    rssKiB: {
      runner: process.memoryUsage.rss() / 1024,
      browser,
      manager: broker.rss,
      interactiveWorker: children[0]!.rss,
      outputWorker: children[1]!.rss,
    },
  }
}

async function main() {
  const { seconds, cycles, devtools, parallelJobs } = settings(
    process.argv.slice(2),
    process.env.POTTY_SOAK_JOBS,
  )
  watchCoordinator(parallelJobs)
  const repo = fileURLToPath(new URL('../', import.meta.url))
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
  const revision = git('rev-parse', 'HEAD')
  const unchanged = () =>
    !git('status', '--porcelain') && git('rev-parse', 'HEAD') === revision
  const cleanAtStart = unchanged()
  const { vault, directory, runId } = createFixture(repo)
  const manager: Manager = host.connectProject(
    { root: vault, directory, runId },
    { guarded: true, cleanOnly: true },
  )
  let browser, gateway
  let diagnostic: Awaited<ReturnType<typeof diagnosticBrowser>> | undefined
  try {
    assert(manager.owned && !manager.persistent && manager.pid)
    const control = await manager.open(() => {})
    control.send({
      type: 'input',
      text: 'stty -echo; ' + keyReader + '\r',
    })
    await control.detach()
    gateway = await serveWeb(manager, {
      root: vault,
      appOrigin: undefined,
      profile: { mode: 'clean' },
    })
    const env = {
      HOME: join(directory, 'home'),
      TMPDIR: join(directory, 'tmp'),
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
    }
    if (devtools) diagnostic = await diagnosticBrowser(devtools, directory, env)
    browser =
      diagnostic?.browser ??
      (await chromium.launch({
        executablePath: process.env.CHROME,
        env,
        args: ['--no-proxy-server'],
      }))
    const cdp = await browser.newBrowserCDPSession()
    const page = await browser.newPage()
    page.setDefaultTimeout(10000)
    let errors = 0
    page.on('pageerror', () => errors++)
    await page.goto(gateway.url).catch(() => {
      throw Error('Gateway navigation failed')
    })
    await page
      .locator('pre')
      .filter({ hasText: 'READY-' + control.pid })
      .waitFor({ state: 'attached' })
    await page.locator('textarea').focus()
    await page.evaluate((pattern) => {
      const latest = new RegExp(pattern)
      const screen = document.querySelector('pre')!
      let count = 0,
        start = 0
      window.addEventListener(
        'keydown',
        () => {
          start = performance.now()
          screen.dataset.pressed = String(++count)
        },
        true,
      )
      new MutationObserver(() => {
        const acknowledged = Number(latest.exec(screen.textContent)?.[1])
        // A zero marks an unexpected byte. Preserve any mismatch through a
        // later repaint so the driver sees it even between two samples.
        if (acknowledged === 0 || acknowledged > count)
          screen.dataset.unexpected = String(acknowledged)
        if (start && acknowledged === count) {
          screen.dataset.observed = String(count)
          const sent = start
          start = 0
          requestAnimationFrame(() => {
            screen.dataset.ms = String(performance.now() - sent)
            screen.dataset.ack = String(count)
          })
        }
      }).observe(screen, { childList: true })
    }, lastReply.source)
    let output: ReturnType<typeof phaseOutput> | undefined
    let marker = ''
    const load = await manager.open((event) => {
      if (event.type === 'snapshot') {
        output?.frame()
        for (const line of event.snapshot.visibleLines)
          if (/^DRAIN-\d+$/.test(line.text)) marker = line.text
      }
    })
    const workers = memory([control.pid, load.pid]).map((row) => row.parent)
    assert.notEqual(workers[0], workers[1])
    const managerPid = manager.pid
    await diagnostic?.begin()
    const counter = diagnostic ? await countResponses(page) : undefined
    let responses:
      | { send: number; next: number; list: number; encodedBytes: number }
      | undefined
    const { startedAtMs, elapsed } = startMeasurement()
    const resizeEvery = Math.min(30, seconds)
    let keys = 0,
      resizes = 0
    const version = browser.version()
    let active: (() => unknown) | undefined
    async function phase(kind: string, cycle: number, duration = seconds) {
      const latencies: number[] = []
      const previous = resizes
      output = phaseOutput(kind)
      const startMs = elapsed()
      const samples: (Awaited<ReturnType<typeof sample>> & {
        atMs: number
        load1: number
      })[] = []
      active = () => ({
        kind,
        cycle,
        startMs,
        samples,
        latencyMs: latencies.length ? summarize(latencies) : null,
      })
      const measure = async () =>
        samples.push({
          atMs: elapsed(),
          load1: loadavg()[0]!,
          ...(await sample(cdp, managerPid, workers)),
        })
      let next = startMs
      while (elapsed() < startMs + duration * 1000) {
        if (elapsed() >= next) {
          await measure()
          next += 5000
        }
        const sent = elapsed()
        await page.keyboard.press('x')
        const ack = await page.waitForFunction((n) => {
          const { ack, ms, unexpected } = document.querySelector('pre')!.dataset
          if (unexpected !== undefined)
            throw Error(
              unexpected === '0'
                ? 'Unexpected input byte'
                : 'Unexpected extra acknowledgement',
            )
          return ack === String(n) && Number(ms)
        }, ++keys)
        latencies.push(Number(await ack.jsonValue()))
        await ack.dispose()
        if (keys % resizeEvery === 0) {
          const grid = await page.locator('#grid').innerText()
          await page.setViewportSize(
            ++resizes % 2
              ? { width: 1024, height: 650 }
              : { width: 1280, height: 720 },
          )
          const resized = await page.waitForFunction(
            (old) => document.querySelector('#grid')!.textContent !== old,
            grid,
          )
          await resized.dispose()
        }
        await sleep(Math.max(0, sent + 500 - elapsed()))
      }
      await measure()
      const latest = await page
        .locator('pre')
        .evaluate(
          ({ dataset, textContent }, pattern) =>
            dataset.unexpected === undefined
              ? Number(new RegExp(pattern).exec(textContent)?.[1])
              : -1,
          lastReply.source,
        )
      assert.equal(latest, keys, 'Unexpected final acknowledgement')
      assert.equal(errors, 0, 'Browser errors')
      assert(
        (await manager.list()).some(
          (s) => s.id === control.id && s.pid === control.pid && s.attached,
        ),
        'Interactive session changed',
      )
      const progress = output.finish()
      output = undefined
      active = undefined
      return {
        kind,
        cycle,
        startMs,
        endMs: elapsed(),
        resizes: resizes - previous,
        ...progress,
        latencyMs: summarize(latencies),
        samples,
      }
    }
    const phases: Awaited<ReturnType<typeof phase>>[] = []
    function save(interrupted?: object) {
      const file = interrupted ? 'soak-partial.json' : 'soak.json'
      const report = {
        revision,
        startedAtMs,
        parallelJobs,
        ...((parallelJobs ?? 1) > 1 ? { parallelRunId: runId } : {}),
        ...(devtools ? { devtools, responses } : {}),
        clean: !interrupted && cleanAtStart && unchanged(),
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        chromium: version,
        seconds,
        cycles,
        resizeEvery,
        keys,
        resizes,
        elapsedMs: elapsed(),
        phases,
        ...(interrupted ? { interrupted } : {}),
      }
      writeFileSync(
        join(directory, 'reports', file),
        JSON.stringify(report, null, 2) + '\n',
        { flag: 'wx', mode: 0o600 },
      )
      console.log(`.potty-dev/${runId}/reports/${file}`)
    }
    try {
      phases.push(await phase('warmup', 0, Math.min(seconds, 15)))
      phases.push(await phase('control', 0))
      for (let cycle = 1; cycle <= cycles; cycle++) {
        const stop = 'stop-' + cycle
        load.send({
          type: 'input',
          text: `while [[ ! -e ${stop} ]]; do printf '\\033[32m%03000d\\033[0m\\n' 1; sleep 0.02; done; printf '\\nDRAIN-%d\\n' ${cycle}\r`,
        })
        phases.push(await phase('output', cycle))
        writeFileSync(join(vault, stop), '', { flag: 'wx', mode: 0o600 })
        for (let i = 0; i < 200 && marker !== 'DRAIN-' + cycle; i++)
          await sleep(50)
        assert.equal(marker, 'DRAIN-' + cycle, 'Missing final output marker')
        phases.push(await phase('recovery', cycle))
      }
      if (counter) {
        diagnostic!.verify()
        responses = await counter.evaluate((read) => read())
        assert(
          Object.values(responses).every(
            (n) => Number.isSafeInteger(n) && n > 0,
          ),
          'Missing network counters',
        )
      }
    } catch (error) {
      // Preserve timing and RSS even if the page stopped responding. Keep
      // exception text, process IDs and the contents of the screen private.
      const screen = await page
        .locator('pre')
        .evaluate(
          ({ dataset }) => ({
            pressed: Number(dataset.pressed ?? 0),
            observed: Number(dataset.observed ?? 0),
            frame: Number(dataset.ack ?? 0),
            ...(dataset.unexpected !== undefined && {
              unexpected: Number(dataset.unexpected),
            }),
          }),
          undefined,
          { timeout: 1000 },
        )
        .catch(() => null)
      try {
        save({ active: active?.(), screen, errors, load1: loadavg()[0] })
      } catch {
        console.error('Could not write partial soak measurements.')
      }
      throw error
    }
    save()
  } finally {
    await Promise.all([
      diagnostic ? diagnostic.close() : browser?.close(),
      gateway?.close(),
      manager.close(),
    ])
  }
}

if (import.meta.main) await main()
