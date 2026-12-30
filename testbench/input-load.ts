import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'
import { serveWeb } from '../dist/runtime/apps/web/server.mjs'
import host from '../dist/runtime/packages/sidecar/host.cjs'
import type { Manager } from '../packages/sidecar/src/types.ts'
import { profileBrowser } from './browser-memory.ts'
import { createFixture } from './fixture.mjs'

const initial = {
  requests: 0,
  replies: 0,
  consumed: 0,
  presses: 0,
  releases: 0,
  resizes: 0,
}

declare global {
  interface Window {
    inputLoad: { counts: typeof initial; wait(keys: number): Promise<void> }
  }
}

// Count completed reads by the actual app. Never clone or read a response
// here on the app's behalf. Fetch completion alone only proves header receipt.
function monitor(counts: typeof initial) {
  const fetch = window.fetch
  let wake: (() => void) | undefined
  window.fetch = async (...args) => {
    if (args[0] !== '/send') return fetch(...args)
    const { events } = JSON.parse(String(args[1]?.body))
    counts.requests++
    const response = await fetch(...args)
    counts.replies++
    const read = response.arrayBuffer.bind(response)
    response.arrayBuffer = async () => {
      const body = await read()
      if (response.ok && response.bodyUsed) {
        counts.consumed++
        for (const event of events) {
          if (event.type === 'key' && event.action === 'press') counts.presses++
          if (event.type === 'key' && event.action === 'release')
            counts.releases++
          if (event.type === 'resize') counts.resizes++
        }
        wake?.()
      }
      return body
    }
    return response
  }
  async function wait(keys: number) {
    const done = () =>
      counts.releases >= keys && counts.requests === counts.consumed
    if (done()) return
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error('Missing acknowledgement')),
        10000,
      )
      wake = () => {
        if (!done()) return
        clearTimeout(timer)
        wake = undefined
        resolve()
      }
    })
  }
  window.inputLoad = { counts, wait }
}

export function workload(args: string[]) {
  const { values } = parseArgs({
    args,
    options: { smoke: { type: 'boolean' }, profile: { type: 'boolean' } },
  })
  // Two key events per key plus resizes. Require the measured request
  // count too, so batching cannot accidentally weaken the regression.
  return {
    profile: !!values.profile,
    keys: values.smoke ? 60 : 8520,
    resizeEvery: 30,
    minimumRequests: values.smoke ? 100 : 17000,
  }
}

export function verifyInput(
  plan: ReturnType<typeof workload>,
  counts: typeof initial,
) {
  assert.ok(
    counts.requests >= plan.minimumRequests,
    'Insufficient input requests',
  )
  assert.equal(counts.replies, counts.requests)
  assert.equal(counts.consumed, counts.requests)
  assert.equal(counts.presses, plan.keys)
  assert.equal(counts.releases, plan.keys)
  assert.ok(counts.resizes >= plan.keys / plan.resizeEvery)
}

async function main() {
  const plan = workload(process.argv.slice(2))
  const repo = fileURLToPath(new URL('../', import.meta.url))
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: repo,
    encoding: 'utf8',
  }).trim()
  const { vault, directory, runId } = createFixture(repo)
  const started = performance.now()
  const manager: Manager = host.connectProject(
    { root: vault, directory, runId },
    { guarded: true, cleanOnly: true },
  )
  let gateway, browser
  const progress = {
    keys: 0,
    observed: 0,
    resizes: 0,
    identityChecks: 0,
    pageErrors: 0,
  }
  const samples: (Awaited<ReturnType<typeof profileBrowser>> & {
    keys: number
    detached: boolean
  })[] = []
  let counts: typeof initial | null = null
  let stage = 'startup'
  try {
    assert.ok(manager.owned && !manager.persistent)
    const control = await manager.open(() => {})
    const pattern = 'abcdefghijklmnopqrstuvwxyz'
    control.send({
      type: 'input',
      text:
        'stty -echo; pattern=' +
        pattern +
        '; i=0; echo READY-$$; while IFS= read -rsn1 key; do [[ "$key" == "${pattern:i%26:1}" ]] || break; printf "\\rACK-%d!" "$((++i))"; done\r',
    })
    await control.detach()
    gateway = await serveWeb(manager, {
      root: vault,
      appOrigin: undefined,
      profile: { mode: 'clean' },
      host: 'input-test',
      account: 'tester',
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
    const page = await browser.newPage()
    page.setDefaultTimeout(10000)
    const probe = plan.profile
      ? {
          browser: await browser.newBrowserCDPSession(),
          page: await page.context().newCDPSession(page),
        }
      : undefined
    async function measure(detached = false) {
      if (probe)
        samples.push({
          keys: progress.keys,
          detached,
          ...(await profileBrowser(probe.browser, probe.page)),
        })
    }
    page.on('pageerror', () => progress.pageErrors++)
    await page.addInitScript(monitor, initial)
    // Close even if a wedged renderer never runs its per-key timer.
    const deadline = setTimeout(() => void page.close().catch(() => {}), 300000)
    try {
      stage = 'ready'
      await page.goto(gateway.url)
      await page
        .locator('pre')
        .filter({ hasText: 'READY-' + control.pid })
        .waitFor({ state: 'attached' })
      await page.locator('textarea').focus()
      if (probe) await measure()
      while (progress.keys < plan.keys) {
        stage = 'input'
        await page.keyboard.press(pattern[progress.keys % pattern.length]!)
        await page.evaluate((n) => window.inputLoad.wait(n), ++progress.keys)
        if (progress.keys % plan.resizeEvery) continue
        stage = 'screen'
        await page
          .locator('pre')
          .filter({ hasText: 'ACK-' + progress.keys + '!' })
          .waitFor({ state: 'attached' })
        await page.evaluate(() => new Promise(requestAnimationFrame))
        progress.observed = progress.keys
        stage = 'resize'
        const grid = await page.locator('#grid').innerText()
        await page.setViewportSize(
          progress.resizes % 2
            ? { width: 1280, height: 720 }
            : { width: 1024, height: 650 },
        )
        const resized = await page.waitForFunction(
          (previous) =>
            document.querySelector('#grid')!.textContent !== previous,
          grid,
        )
        await resized.dispose()
        progress.resizes++
        stage = 'identity'
        const [session] = await manager.list()
        assert.ok(
          session?.attached &&
            session.id === control.id &&
            session.pid === control.pid,
        )
        assert.equal(
          await page.locator('#grid').innerText(),
          session.cols + ' × ' + session.rows,
        )
        progress.identityChecks++
        assert.equal(progress.pageErrors, 0)
        if (
          probe &&
          (progress.keys % 1200 === 0 || progress.keys === plan.keys)
        )
          await measure()
      }
      stage = 'drain'
      await page.locator('#detach').click()
      await page
        .locator('#message')
        .filter({ hasText: /^Detached$/ })
        .waitFor()
      assert.equal((await manager.list())[0]?.attached, false)
      counts = await page.evaluate(() => window.inputLoad.counts)
      verifyInput(plan, counts)
      if (probe) await measure(true)
      assert.equal(progress.pageErrors, 0)
      stage = 'complete'
    } finally {
      clearTimeout(deadline)
      counts ??= await page
        .locator('body')
        .evaluate(() => window.inputLoad.counts, undefined, { timeout: 1000 })
        .catch(() => null)
    }
  } catch {
    // Playwright errors can include the private launch link or screen contents.
    process.exitCode = 1
  } finally {
    const cleanup = await Promise.allSettled([
      browser?.close(),
      gateway?.close(),
      manager.close(),
    ])
    if (cleanup.some(({ status }) => status === 'rejected')) {
      stage = 'cleanup'
      process.exitCode = 1
    }
    const report = {
      revision,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      chromium: browser?.version(),
      plan,
      stage,
      progress,
      counts,
      ...(plan.profile ? { samples } : {}),
      elapsedMs: Math.round(performance.now() - started),
    }
    const file = 'input-load.json'
    writeFileSync(
      join(directory, 'reports', file),
      JSON.stringify(report, null, 2) + '\n',
      { flag: 'wx', mode: 0o600 },
    )
    console.log(`.potty-dev/${runId}/reports/${file}`, stage, progress, counts)
  }
}

if (import.meta.main) await main()
