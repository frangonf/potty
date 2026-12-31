import assert from 'node:assert/strict'
import type { browserMemory } from './browser-memory.ts'
import { validateSoakJobs } from './soak-jobs.ts'
import { coversOutput } from './soak-output.ts'

type Progress = { keys: number; resizes: number; outputSnapshots: number }

export function guestProgress(
  expected: Progress,
  actual: Progress,
  output: boolean,
) {
  assert.equal(actual.keys, expected.keys, 'Unexpected guest acknowledgement')
  assert.equal(actual.resizes, expected.resizes, 'Unexpected guest resize')
  const delta = actual.outputSnapshots - expected.outputSnapshots
  assert(
    Number.isSafeInteger(delta) && delta >= (output ? 2 : 0),
    'Missing guest output',
  )
  return delta
}

type Sample = {
  atMs: number
  runnerKiB: number
  chromiumKiB: Awaited<ReturnType<typeof browserMemory>>
}

export type GuestPhase = {
  kind: string
  cycle: number
  startMs: number
  endMs: number
  maxOutputGapMs?: number
  samples: Sample[]
  latencyMs: { p95: number }
}

function integer(
  n: unknown,
  min = 0,
  max = Number.MAX_SAFE_INTEGER,
): n is number {
  return (
    typeof n === 'number' && Number.isSafeInteger(n) && n >= min && n <= max
  )
}

// Validate the windows used by the trend independently of the stored summary.
function windows(phases: GuestPhase[], seconds: number, cycles: number) {
  assert(
    Array.isArray(phases) && phases.length === 2 + cycles * 2,
    'Missing guest phases',
  )
  let end = 0,
    previous = 0
  for (const [i, phase] of phases.entries()) {
    const { startMs, endMs, samples, latencyMs } = phase
    const kind =
      i === 0 ? 'warmup' : i === 1 ? 'control' : i % 2 ? 'recovery' : 'output'
    assert(
      phase.kind === kind && phase.cycle === Math.floor(i / 2),
      'Unexpected guest phase',
    )
    const duration = 1000 * (i ? seconds : Math.min(seconds, 15))
    assert(
      integer(startMs, end, end + 10000) && integer(endMs, startMs + duration),
      'Invalid guest timing',
    )
    assert(
      Number.isFinite(latencyMs?.p95) && latencyMs.p95 >= 0,
      'Invalid guest p95',
    )
    assert(
      Array.isArray(samples) && samples.length >= 2,
      'Missing guest memory samples',
    )
    for (const { atMs, chromiumKiB, runnerKiB } of samples) {
      assert(
        integer(
          atMs,
          Math.max(startMs, previous),
          Math.min(endMs, previous + 10000),
        ),
        'Gap in guest memory samples',
      )
      previous = atMs
      assert(
        Number.isFinite(runnerKiB) &&
          runnerKiB > 0 &&
          chromiumKiB &&
          Object.keys(chromiumKiB).length === 4 &&
          integer(chromiumKiB.main, 1) &&
          integer(chromiumKiB.renderer, 1) &&
          integer(chromiumKiB.gpu) &&
          integer(chromiumKiB.other),
        'Invalid guest process memory',
      )
    }
    assert(endMs - previous <= 10000, 'Missing end of guest phase')
    end = endMs
  }
  return end
}

export function validateGuestRun(report: unknown): void {
  assert(
    report && typeof report === 'object' && !('interrupted' in report),
    'Incomplete guest run',
  )
  const r = report as Record<string, unknown>
  const { seconds, cycles, phases, assets, parallelJobs, parallelRunId } = r
  assert(
    integer(seconds, 2, 3600) && integer(cycles, 1, 10),
    'Invalid guest duration',
  )
  assert(
    r.workload === 'guest' &&
      r.devtools === undefined &&
      r.disposed === true &&
      r.workers === 1 &&
      r.errors === 0 &&
      r.screenChecks === cycles + 1,
    'Incomplete guest exercise',
  )
  validateSoakJobs(parallelJobs)
  assert(
    (parallelJobs ?? 1) > 1
      ? typeof parallelRunId === 'string' &&
          /^run-[a-zA-Z0-9]{6}$/.test(parallelRunId)
      : parallelRunId === undefined,
    'Invalid parallel fixture',
  )
  assert(
    typeof r.clean === 'boolean' &&
      typeof r.revision === 'string' &&
      /^[a-f0-9]{40}$/.test(r.revision),
    'Invalid guest revision',
  )
  for (const label of [r.node, r.platform, r.arch, r.chromium])
    assert(
      typeof label === 'string' && /^[a-zA-Z0-9.-]{1,32}$/.test(label),
      'Invalid guest runtime',
    )
  for (const path of [
    '/',
    '/probe.js',
    '/potty/worker.mjs',
    '/potty/ghostty.wasm',
    '/potty/unkernel.wasm',
  ]) {
    const hash = (assets as Record<string, unknown>)?.[path]
    assert(
      typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash),
      'Invalid guest asset hash',
    )
  }
  assert(Array.isArray(phases) && integer(r.startedAtMs, 1))
  const end = windows(phases, seconds, cycles)
  const resizeEvery = Math.min(30, seconds)
  assert(
    integer(r.elapsedMs, end) && r.resizeEvery === resizeEvery,
    'Invalid guest run settings',
  )
  let keys = 0,
    resizes = 0
  for (const phase of phases) {
    const { latencyMs, guestMemory, outputSnapshots, maxOutputGapMs } = phase
    const { count, p50, p95, max, first120p95, last120p95 } = latencyMs
    assert(
      integer(
        count,
        phase.kind === 'warmup' ? 1 : Math.max(1, Math.floor(seconds / 5)),
      ) &&
        [p50, p95, max, first120p95, last120p95].every(
          (n) => Number.isFinite(n) && n >= 0 && n <= max,
        ) &&
        p50 <= p95,
      'Invalid guest latency',
    )
    keys += count
    assert(integer(phase.resizes))
    resizes += phase.resizes
    assert(resizes === Math.floor(keys / resizeEvery), 'Missing guest resize')
    assert(
      integer(guestMemory?.totalKiB, 1) &&
        integer(guestMemory.availableKiB, 0, guestMemory.totalKiB),
      'Invalid guest memory sample',
    )
    assert(
      phase.kind === 'output'
        ? integer(outputSnapshots, 2) &&
            coversOutput(outputSnapshots, maxOutputGapMs, seconds)
        : outputSnapshots === 0 && maxOutputGapMs === undefined,
      'Unexpected guest output',
    )
  }
  assert(
    integer(keys, 1) && keys === r.keys && resizes === r.resizes,
    'Inconsistent guest totals',
  )
}

// Internal summary for completed 3 x 600 second runs only. Renderer RSS
// includes both the page and its dedicated worker. Never add it a second
// time to the browser total or mix guest RAM with process RSS.
export function guestTrend(phases: GuestPhase[]) {
  windows(phases, 600, 3)
  const recoveries = phases.filter((p) => p.kind === 'recovery')
  const outputs = phases.filter((p) => p.kind === 'output')
  const investigate: string[] = []
  if (outputs.some((p) => p.latencyMs.p95 >= 75)) investigate.push('latency')
  const all = phases.flatMap((p) => p.samples)
  function component(name: string, rss: (sample: Sample) => number) {
    const recoveryKiB = recoveries.map((p) => {
      const values = p.samples
        .filter((s) => s.atMs >= p.endMs - 60000)
        .map(rss)
        .sort((a, b) => a - b)
      const n = values.length
      assert(n > 0, 'Missing guest recovery samples')
      return (values[Math.floor((n - 1) / 2)]! + values[Math.floor(n / 2)]!) / 2
    })
    const deltaKiB = recoveryKiB[2]! - recoveryKiB[0]!
    const limitKiB = Math.max(16 * 1024, recoveryKiB[0]! / 10)
    if (deltaKiB > limitKiB) investigate.push(name)
    return {
      recoveryKiB,
      deltaKiB,
      limitKiB,
      peakKiB: Math.max(...all.map(rss)),
    }
  }
  return {
    browser: component('browser', (s) =>
      Object.values(s.chromiumKiB).reduce((a, b) => a + b, 0),
    ),
    renderer: component('renderer', (s) => s.chromiumKiB.renderer),
    runner: component('runner', (s) => s.runnerKiB),
    investigate,
  }
}
