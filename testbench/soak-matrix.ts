// Build once before launching the matrix. Each soak owns its browser, project
// and measurements. Completion here says nothing about performance budgets.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  accessSync,
  constants,
  lstatSync,
  readFileSync,
  statSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { createFixture } from './fixture.mjs'
import { guestTrend, validateGuestRun } from './guest-soak-metrics.ts'
import { summarizeSoak, validateHostRun } from './soak-report.ts'

const supported = ['host', 'guest', 'default', 'bounded', 'off'] as const
type Profile = (typeof supported)[number]
type Options = ReturnType<typeof settings>
type Lane = { profile: Profile; run: number }
type Result = Lane & {
  status: 'completed' | 'failed' | 'timed-out' | 'cancelled'
  report: string | null
  investigate?: string[]
}
type Child = { code: number | null; stdout: string }

export function settings(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      seconds: { type: 'string', default: '60' },
      cycles: { type: 'string', default: '3' },
      jobs: { type: 'string', default: '2' },
      runs: { type: 'string', default: '1' },
      profiles: { type: 'string', default: 'host,guest' },
    },
  })
  const seconds = Number(values.seconds)
  const cycles = Number(values.cycles)
  const jobs = Number(values.jobs)
  const runs = Number(values.runs)
  const profiles =
    values.profiles === 'all' ? [...supported] : values.profiles.split(',')
  assert(Number.isInteger(seconds) && seconds >= 2 && seconds <= 3600)
  assert(Number.isInteger(cycles) && cycles >= 1 && cycles <= 10)
  assert(Number.isInteger(jobs) && jobs >= 1 && jobs <= 10)
  assert(runs === 1 || runs === 2)
  assert(new Set(profiles).size === profiles.length)
  assert(profiles.every((p): p is Profile => supported.some((s) => p === s)))
  return {
    seconds,
    cycles,
    runs,
    profiles,
    jobs: Math.min(jobs, profiles.length * runs),
  }
}

// Derive flags from this lane's actual samples. Short profiles only test
// function and isolation. No child-provided messages go into the summary.
export function profileFlags(
  plan: Options,
  profile: Profile,
  runId: string,
  text: string,
) {
  const r = JSON.parse(text)
  const guest = profile === 'guest'
  assert(!('interrupted' in r))
  assert.equal(r.seconds, plan.seconds)
  assert.equal(r.cycles, plan.cycles)
  assert.equal(r.parallelJobs, plan.jobs)
  assert.equal(r.parallelRunId, plan.jobs > 1 ? runId : undefined)
  assert.equal(r.workload, guest ? 'guest' : undefined)
  assert.equal(r.devtools, guest || profile === 'host' ? undefined : profile)
  if (guest) validateGuestRun(r)
  else validateHostRun(r)
  if (plan.seconds !== 600 || plan.cycles !== 3) return
  return guest ? guestTrend(r.phases).investigate : summarizeSoak(r).investigate
}

export function childArgs({ seconds, cycles }: Options, profile: Profile) {
  return [
    profile === 'guest' ? 'testbench/guest-soak.ts' : 'testbench/soak.ts',
    '--seconds',
    String(seconds),
    '--cycles',
    String(cycles),
    ...(profile === 'host' || profile === 'guest'
      ? []
      : ['--devtools', profile]),
  ]
}

type Runner = {
  launch(lane: Lane, signal: AbortSignal): Promise<Child>
  isReport(path: string): boolean
  signal?: AbortSignal
  deadline?(ms: number): AbortSignal
}

export async function matrix(options: Options, runner: Runner) {
  const { profiles, runs, jobs, seconds, cycles } = options
  const queue = profiles.map((profile) => ({ profile, run: 1 }))
  if (runs === 2)
    queue.push(...profiles.toReversed().map((profile) => ({ profile, run: 2 })))
  const results: Result[] = queue.map((lane) => ({
    ...lane,
    status: 'cancelled',
    report: null,
  }))
  const owners = new Map<string, Result>()
  // Warmup, control, output/recovery pairs, then slack for setup and drains.
  const duration = Math.min(15, seconds) + seconds * (1 + 2 * cycles)
  const limit = 1000 * (duration + 120 + 15 * cycles)
  let next = 0
  async function worker() {
    while (!runner.signal?.aborted && next < results.length) {
      const row = results[next++]!
      const timeout = runner.deadline?.(limit) ?? AbortSignal.timeout(limit)
      const stop = runner.signal
        ? AbortSignal.any([runner.signal, timeout])
        : timeout
      row.status = 'failed'
      try {
        const { code, stdout } = await runner.launch(row, stop)
        const match =
          /^(\.potty-dev\/(run-[a-zA-Z0-9]{6})\/reports\/(guest-)?soak(-partial)?\.json)\n$/.exec(
            stdout,
          )
        if (!match || Boolean(match[3]) !== (row.profile === 'guest')) continue
        const partial = Boolean(match[4])
        // A lane can finish writing its partial report during SIGTERM cleanup.
        if (!partial && (stop.aborted || code !== 0)) continue
        const path = match[1]!
        const id = match[2]!
        if (!runner.isReport(path)) continue
        const previous = owners.get(id)
        if (previous) {
          if (previous.status === 'completed') previous.status = 'failed'
          previous.report = null
          continue
        }
        owners.set(id, row)
        row.report = path
        if (!partial) row.status = 'completed'
      } catch {
        // Child diagnostics and arbitrary filesystem errors can contain private text.
      } finally {
        if (stop.aborted)
          row.status =
            stop.reason === timeout.reason ? 'timed-out' : 'cancelled'
      }
    }
  }
  await Promise.all(Array.from({ length: jobs }, worker))
  return { schemaVersion: 1, ...options, results }
}

async function launch(
  repo: string,
  env: NodeJS.ProcessEnv,
  args: string[],
  signal: AbortSignal,
): Promise<Child> {
  signal.throwIfAborted()
  const child = spawn(process.execPath, args, {
    cwd: repo,
    env,
    detached: true,
    stdio: ['ignore', 'pipe', 'ignore', 'ipc'],
  })
  let stdout = ''
  let failed = false
  assert(child.stdout)
  child.stdout.setEncoding('utf8').on('data', (text: string) => {
    stdout = (stdout + text).slice(0, 128)
  })
  child.once('error', () => (failed = true))
  child.stdout.once('error', () => (failed = true))
  // Signal only this lane's Unix group. Give Playwright time to close its
  // separate Chromium group and the sidecar time to close its PTYs.
  function group(sig: NodeJS.Signals | 0) {
    if (!child.pid) return false
    try {
      return process.kill(-child.pid, sig)
    } catch (error) {
      if (error.code !== 'ESRCH') failed = true
      return false
    }
  }
  let retry: NodeJS.Timeout | undefined
  let force: NodeJS.Timeout | undefined
  function stop() {
    group('SIGTERM')
    // A second signal asks Playwright to force a stalled browser close.
    retry = setTimeout(() => group('SIGTERM'), 4000)
    force = setTimeout(() => group('SIGKILL'), 8000)
  }
  signal.addEventListener('abort', stop, { once: true })
  const code = await new Promise<number | null>((resolve) =>
    child.once('close', resolve),
  )
  clearTimeout(retry)
  clearTimeout(force)
  signal.removeEventListener('abort', stop)
  if (code === 0 && !signal.aborted) group('SIGKILL')
  else if (group('SIGTERM'))
    for (let i = 0; group(0); i++) {
      if (i === 40) {
        group('SIGKILL')
        break
      }
      await sleep(100)
    }
  return { code: failed ? null : code, stdout }
}

async function main() {
  const options = settings(process.argv.slice(2))
  assert(process.platform !== 'win32')
  if (options.profiles.some((p) => p !== 'host' && p !== 'guest')) {
    try {
      const file = process.env.CHROME
      assert(file && isAbsolute(file) && statSync(file).isFile())
      accessSync(file, constants.X_OK)
    } catch {
      console.error(
        'Set CHROME to the absolute path of a test Chromium executable for recording diagnostics.',
      )
      process.exitCode = 1
      return
    }
  }
  const repo = realpathSync(join(import.meta.dirname, '..'))
  // Initialize the ownership marker before any child can race to create it.
  const { directory, runId } = createFixture(repo)
  const existing = new Set(readdirSync(join(repo, '.potty-dev')))
  // Keep the installed Playwright browser cache discoverable with a synthetic
  // home. Setting CHROME to Chromium's full executable would bypass its shell.
  const cache =
    process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Caches')
      : process.env.XDG_CACHE_HOME || join(homedir(), '.cache')
  const env = {
    PATH: process.env.PATH,
    LANG: 'C.UTF-8',
    CHROME: process.env.CHROME,
    PLAYWRIGHT_BROWSERS_PATH:
      process.env.PLAYWRIGHT_BROWSERS_PATH || join(cache, 'ms-playwright'),
    GIT_OPTIONAL_LOCKS: '0',
    POTTY_SOAK_JOBS: String(options.jobs),
  }
  const controller = new AbortController()
  const stop = () => controller.abort()
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.on(sig, stop)
  const summary = await matrix(options, {
    signal: controller.signal,
    launch({ profile, run }, signal) {
      console.error(profile, 'run', run, 'started')
      const label = profile + '-' + run
      const HOME = join(directory, 'home', label),
        TMPDIR = join(directory, 'tmp', label)
      for (const dir of [HOME, TMPDIR]) mkdirSync(dir, { mode: 0o700 })
      return launch(
        repo,
        { ...env, HOME, TMPDIR },
        childArgs(options, profile),
        signal,
      )
    },
    isReport(path) {
      if (existing.has(path.split('/')[1]!)) return false
      const full = join(repo, path)
      if (realpathSync(full) !== full) return false
      const file = lstatSync(full)
      return file.isFile() && file.size > 0 && file.size <= 16 * 1024 * 1024
    },
  })
  for (const row of summary.results) {
    if (row.status === 'completed' && row.report) {
      try {
        row.investigate = profileFlags(
          options,
          row.profile,
          row.report.split('/')[1]!,
          readFileSync(join(repo, row.report), 'utf8'),
        )
      } catch {
        row.status = 'failed'
      }
    }
    console.error(row.profile, 'run', row.run, row.status)
    if (row.investigate?.length)
      console.error('Investigate', ...row.investigate)
    if (row.status !== 'completed') process.exitCode = 1
  }
  writeFileSync(
    join(directory, 'reports', 'soak-matrix.json'),
    JSON.stringify(summary, null, 2) + '\n',
    { flag: 'wx', mode: 0o600 },
  )
  const path = '.potty-dev/' + runId + '/reports/soak-matrix.json'
  console.error('Matrix report', path)
  console.log(path)
}

if (import.meta.main) {
  try {
    await main()
  } catch {
    console.error(
      'Could not run the soak matrix. Use --seconds 2–3600, --cycles 1–10, --runs 1–2, --jobs 1–10 and --profiles all or a subset of host,guest,default,bounded,off.',
    )
    process.exitCode = 1
  }
}
