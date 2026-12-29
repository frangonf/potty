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
import { createFixture } from './fixture.mjs'

export function settings(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      seconds: { type: 'string', default: '60' },
      cycles: { type: 'string', default: '3' },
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
  return { seconds, cycles }
}

export function summarize(values: number[]) {
  return {
    ...stats(values),
    first120p95: stats(values.slice(0, 120)).p95,
    last120p95: stats(values.slice(-120)).p95,
  }
}

// Request only the numeric fields of the test processes. ps reports RSS in KiB
// on Linux and macOS. Never include a process ID or command in the report.
function memory(ids: number[]) {
  const output = execFileSync(
    'ps',
    ['-p', ids.join(','), '-o', 'pid=,ppid=,rss='],
    {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    },
  )
  const rows = new Map<number, { parent: number; rss: number }>()
  for (const row of output.trim().split('\n')) {
    const [pid, parent, rss] = row.trim().split(/\s+/).map(Number)
    assert(pid && parent && rss)
    rows.set(pid, { parent, rss })
  }
  return ids.map((id) => {
    const row = rows.get(id)
    assert(row, 'Test process exited')
    return row
  })
}

async function sample(cdp: CDPSession, manager: number, workers: number[]) {
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
  const browser = memory(processInfo.map((p) => p.id)).reduce(
    (sum, p) => sum + p.rss,
    0,
  )
  const [broker, ...children] = memory([manager, ...workers])
  assert(
    broker && children.every((row) => row.parent === manager),
    'Unexpected worker parent',
  )
  return {
    runner: process.memoryUsage.rss() / 1024,
    browser,
    manager: broker.rss,
    interactiveWorker: children[0]!.rss,
    outputWorker: children[1]!.rss,
  }
}

async function main() {
  const { seconds, cycles } = settings(process.argv.slice(2))
  const repo = fileURLToPath(new URL('../', import.meta.url))
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
  const revision = git('rev-parse', 'HEAD')
  const unchanged = () =>
    !git('status', '--porcelain') && git('rev-parse', 'HEAD') === revision
  const cleanAtStart = unchanged()
  const startedAtMs = Date.now()
  const { vault, directory, runId } = createFixture(repo)
  const manager: Manager = host.connectProject(
    { root: vault, directory, runId },
    { guarded: true, cleanOnly: true },
  )
  let browser, gateway
  try {
    assert(manager.owned && !manager.persistent && manager.pid)
    const control = await manager.open(() => {})
    control.send({
      type: 'input',
      text: 'stty -echo; i=0; echo READY-$$; while IFS= read -rsn1 key; do printf \'\\nACK-%d!\\n\' "$((++i))"; done\r',
    })
    await control.detach()
    gateway = await serveWeb(manager, {
      root: vault,
      appOrigin: undefined,
      profile: { mode: 'clean' },
    })
    browser = await chromium.launch({
      executablePath: process.env.CHROME,
      env: {
        HOME: join(directory, 'home'),
        TMPDIR: join(directory, 'tmp'),
        PATH: '/usr/bin:/bin',
        LANG: 'C.UTF-8',
      },
      args: ['--no-proxy-server'],
    })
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
    await page.evaluate(() => {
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
        if (start && screen.textContent.includes('ACK-' + count + '!')) {
          screen.dataset.observed = String(count)
          const sent = start
          start = 0
          requestAnimationFrame(() => {
            screen.dataset.ms = String(performance.now() - sent)
            screen.dataset.ack = String(count)
          })
        }
      }).observe(screen, { childList: true })
    })
    let snapshots = 0,
      marker = ''
    const load = await manager.open((event) => {
      if (event.type === 'snapshot') {
        snapshots++
        for (const line of event.snapshot.visibleLines)
          if (/^DRAIN-\d+$/.test(line.text)) marker = line.text
      }
    })
    const workers = memory([control.pid, load.pid]).map((row) => row.parent)
    assert.notEqual(workers[0], workers[1])
    const managerPid = manager.pid
    const started = performance.now()
    const elapsed = () => Math.round(performance.now() - started)
    const resizeEvery = Math.min(30, seconds)
    let keys = 0,
      resizes = 0
    const version = browser.version()
    let active: (() => unknown) | undefined
    async function phase(kind: string, cycle: number, duration = seconds) {
      const latencies: number[] = []
      const before = snapshots,
        previous = resizes
      const startMs = elapsed()
      const samples: {
        atMs: number
        load1: number
        rssKiB: Awaited<ReturnType<typeof sample>>
      }[] = []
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
          rssKiB: await sample(cdp, managerPid, workers),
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
          const { ack, ms } = document.querySelector('pre')!.dataset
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
      assert.equal(errors, 0, 'Browser errors')
      assert(
        (await manager.list()).some(
          (s) => s.id === control.id && s.pid === control.pid && s.attached,
        ),
        'Interactive session changed',
      )
      active = undefined
      return {
        kind,
        cycle,
        startMs,
        endMs: elapsed(),
        resizes: resizes - previous,
        outputSnapshots: snapshots - before,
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
        const output = await phase('output', cycle)
        phases.push(output)
        assert(output.outputSnapshots > 1, 'Missing sustained output')
        writeFileSync(join(vault, stop), '', { flag: 'wx', mode: 0o600 })
        for (let i = 0; i < 200 && marker !== 'DRAIN-' + cycle; i++)
          await sleep(50)
        assert.equal(marker, 'DRAIN-' + cycle, 'Missing final output marker')
        phases.push(await phase('recovery', cycle))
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
    await Promise.all([browser?.close(), gateway?.close(), manager.close()])
  }
}

if (import.meta.main) await main()
