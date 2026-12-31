import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  guestTrend,
  guestProgress,
  validateGuestRun,
} from './guest-soak-metrics.ts'

test('guest progress needs the exact reply and resize counts and fresh output', () => {
  const snapshot = { keys: 61, resizes: 2, outputSnapshots: 520 }
  const expected = { keys: 61, resizes: 2, outputSnapshots: 500 }
  assert.equal(guestProgress(expected, snapshot, true), 20)
  for (const delta of [-1, 1]) {
    assert.throws(() =>
      guestProgress(expected, { ...snapshot, keys: 61 + delta }, true),
    )
    assert.throws(() =>
      guestProgress(expected, { ...snapshot, resizes: 2 + delta }, true),
    )
  }
  assert.equal(guestProgress(expected, expected, false), 0)
  for (const count of [499, 500, 501, NaN]) {
    assert.throws(() =>
      guestProgress(expected, { ...snapshot, outputSnapshots: count }, true),
    )
  }
  assert.throws(() =>
    guestProgress(expected, { ...snapshot, outputSnapshots: 0 }, false),
  )
})

function fixture(seconds = 600, cycles = 3, rendererMiB = 200, p95 = 74.99) {
  let keys = 0,
    resizes = 0,
    endMs = 0
  const resizeEvery = Math.min(30, seconds)
  const phases = Array.from({ length: 2 + cycles * 2 }, (_, index) => {
    const cycle = Math.floor(index / 2)
    const kind =
      index === 0
        ? 'warmup'
        : index === 1
          ? 'control'
          : index % 2
            ? 'recovery'
            : 'output'
    const duration = index ? seconds : Math.min(seconds, 15)
    const startMs = endMs + 50
    endMs = startMs + 1000 * duration
    const count = duration * 2
    const before = resizes
    keys += count
    resizes = Math.floor(keys / resizeEvery)
    const samples = []
    for (let atMs = startMs; ; atMs = Math.min(atMs + 5000, endMs)) {
      const remaining = endMs - atMs
      const base = cycle === 3 ? rendererMiB : 200
      // The boundary sample is the median of the final 13 observations.
      const memory =
        remaining > 60000
          ? 400
          : remaining === 60000
            ? base
            : remaining >= 30000
              ? base - 1
              : base + 5
      samples.push({
        atMs,
        runnerKiB: 102400,
        load1: 2,
        chromiumKiB: { main: 51200, renderer: memory * 1024, gpu: 0, other: 0 },
      })
      if (atMs === endMs) break
    }
    return {
      kind,
      cycle,
      startMs,
      endMs,
      samples,
      resizes: resizes - before,
      latencyMs: {
        count,
        p50: 30,
        p95,
        max: p95 + 1,
        first120p95: p95,
        last120p95: p95,
      },
      outputSnapshots: kind === 'output' ? count * 5 : 0,
      ...(kind === 'output' ? { maxOutputGapMs: 100.5 } : {}),
      guestMemory: { totalKiB: 350000, availableKiB: 310000 },
    }
  })
  return {
    workload: 'guest',
    workers: 1,
    errors: 0,
    disposed: true,
    screenChecks: cycles + 1,
    revision: 'a'.repeat(40),
    clean: true,
    node: 'v24.0.0',
    platform: 'linux',
    arch: 'x64',
    chromium: '144.0',
    assets: Object.fromEntries(
      [
        '/',
        '/probe.js',
        '/potty/worker.mjs',
        '/potty/ghostty.wasm',
        '/potty/unkernel.wasm',
      ].map((path) => [path, 'b'.repeat(64)]),
    ),
    seconds,
    cycles,
    resizeEvery,
    keys,
    resizes,
    phases,
    startedAtMs: 100000,
    elapsedMs: endMs + 150,
  }
}

test('complete guest reports cover short and full profiles and retain their original totals', () => {
  for (const [seconds, cycles] of [
    [2, 1],
    [9, 2],
    [60, 10],
    [600, 3],
  ]) {
    const run = fixture(seconds, cycles)
    validateGuestRun(run)
    validateGuestRun({ ...run, parallelJobs: 2, parallelRunId: 'run-abc123' })
  }
  const run = fixture()
  for (const invalid of [
    { workload: 'host' },
    { disposed: false },
    { screenChecks: 3 },
    { workers: 2 },
    { errors: 1 },
    { interrupted: 'drain' },
    { assets: {} },
    { parallelJobs: 2 },
    { keys: run.keys - 1 },
    { resizes: run.resizes + 1 },
    { resizeEvery: 60 },
    { elapsedMs: run.elapsedMs - 151 },
    { phases: run.phases.slice(2) },
  ])
    assert.throws(() => validateGuestRun({ ...run, ...invalid }))
})

test('guest reports reject missing load evidence, incorrect phase counters and invalid memory', () => {
  const run = fixture(3, 1)
  const phase = run.phases[2]!
  for (const invalid of [
    { kind: 'control' },
    { cycle: 2 },
    { startMs: phase.startMs - 100 },
    { endMs: phase.endMs - 1 },
    { resizes: phase.resizes + 1 },
    { outputSnapshots: 1 },
    { maxOutputGapMs: undefined },
    { maxOutputGapMs: -1 },
    { maxOutputGapMs: 10000.1 },
    { maxOutputGapMs: NaN },
    { guestMemory: undefined },
    { guestMemory: { totalKiB: 1, availableKiB: 2 } },
  ]) {
    run.phases[2] = { ...phase, ...invalid } as typeof phase
    assert.throws(() => validateGuestRun(run))
  }
  run.phases[2] = { ...phase, maxOutputGapMs: 10000 }
  validateGuestRun(run)
  for (const invalid of [
    { count: 0 },
    { p95: NaN },
    { p50: 76 },
    { max: Infinity },
    { first120p95: -1 },
    { last120p95: 100 },
  ]) {
    run.phases[2]!.latencyMs = { ...phase.latencyMs, ...invalid }
    assert.throws(() => validateGuestRun(run))
  }
})

test('recovery medians require covered measurement windows and finite component samples', () => {
  const run = fixture()
  const phase = run.phases.at(-1)!
  const samples = phase.samples
  for (const missing of [
    [],
    [samples[0]!, samples.at(-1)!],
    samples.slice(3),
    samples.slice(0, -3),
    samples.toReversed(),
  ]) {
    phase.samples = missing
    assert.throws(() => validateGuestRun(run))
    assert.throws(() => guestTrend(run.phases))
  }
  phase.samples = samples
  const first = samples[0]!
  for (const invalid of [
    { runnerKiB: 0 },
    { runnerKiB: Infinity },
    { chromiumKiB: {} },
    { chromiumKiB: { ...first.chromiumKiB, gpu: -1 } },
    { chromiumKiB: { ...first.chromiumKiB, renderer: NaN } },
  ]) {
    samples[0] = { ...first, ...invalid } as typeof first
    assert.throws(() => validateGuestRun(run))
    assert.throws(() => guestTrend(run.phases))
  }
  samples[0] = first
  run.phases[2]!.latencyMs.p95 = NaN
  assert.throws(() => guestTrend(run.phases))
})

function profile(rendererMiB: number, p95?: number) {
  return fixture(600, 3, rendererMiB, p95).phases
}
test('guest memory uses only the last recovery minute, including the boundary and excluding early peaks', () => {
  const data = guestTrend(profile(220))
  assert.deepEqual(data.renderer.recoveryKiB, [204800, 204800, 225280])
  assert.equal(data.browser.deltaKiB, 20 * 1024)
  assert.equal(data.browser.limitKiB, 25 * 1024)
  assert.equal(data.renderer.limitKiB, 20 * 1024)
  assert.equal(data.runner.limitKiB, 16 * 1024)
  assert.equal(data.runner.deltaKiB, 0)
  assert.equal(data.renderer.peakKiB, 400 * 1024)
  assert.deepEqual(data.investigate, [])
})

test('guest diagnostics flag excessive growth and slow output independently', () => {
  assert.deepEqual(guestTrend(profile(221)).investigate, ['renderer'])
  assert.deepEqual(guestTrend(profile(226)).investigate, [
    'browser',
    'renderer',
  ])
  const phases = profile(200, 75)
  const last = phases.at(-1)!
  for (const sample of last.samples) sample.runnerKiB += 16 * 1024 + 1
  assert.deepEqual(guestTrend(phases).investigate, ['latency', 'runner'])
  last.samples.length = 0
  assert.throws(() => guestTrend(phases))
  assert.throws(() => guestTrend(profile(200).slice(1)))
  assert.throws(() => guestTrend(profile(200).slice(0, -1)))
})

test('guest memory coverage includes the gap across a drain', () => {
  const report = fixture()
  report.phases[2]!.samples.pop()
  const recovery = report.phases[3]!.samples
  recovery.shift()
  // The fixture leaves 50 ms for the drain between the phases.
  recovery[0]!.atMs -= 50
  validateGuestRun(report)
  guestTrend(report.phases)
  recovery[0]!.atMs++
  assert.throws(() => validateGuestRun(report), /Gap in guest memory samples/)
  assert.throws(() => guestTrend(report.phases), /Gap in guest memory samples/)
})

test('the guest frame count and longest gap must cover the output window', () => {
  const report = fixture()
  const phase = report.phases[2]!
  phase.outputSnapshots = 59
  phase.maxOutputGapMs = 10000
  validateGuestRun(report)
  phase.outputSnapshots--
  assert.throws(() => validateGuestRun(report), /guest output/)
  phase.outputSnapshots = 59
  phase.maxOutputGapMs = 9999
  assert.throws(() => validateGuestRun(report), /guest output/)
})
