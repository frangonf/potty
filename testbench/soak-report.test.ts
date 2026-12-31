import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compareSoaks, summarizeSoak } from './soak-report.ts'
import { settings, startMeasurement } from './soak.ts'

function fixture(startedAtMs = 10000000) {
  const phases = [
    'warmup',
    'control',
    'output',
    'recovery',
    'output',
    'recovery',
    'output',
    'recovery',
  ].map((kind, i) => {
    const startMs = i ? 15000 + (i - 1) * 600000 : 0
    const duration = i ? 600000 : 15000
    return {
      kind,
      cycle: Math.floor(i / 2),
      startMs,
      endMs: startMs + duration,
      latencyMs: {
        count: i ? 1200 : 30,
        p50: 20,
        p95: 25,
        first120p95: 23,
        last120p95: 27,
        max: 100,
      },
      resizes: i ? 40 : 1,
      outputSnapshots: 1200,
      samples: Array.from({ length: duration / 5000 + 1 }, (_, j) => ({
        atMs: startMs + j * 5000,
        load1: 0.75,
        rssKiB: {
          runner: 100 * 1024,
          browser: 200 * 1024,
          manager: 80 * 1024,
          interactiveWorker: 50 * 1024,
          outputWorker: 60 * 1024,
        },
      })),
    }
  })
  return {
    revision: 'a'.repeat(40),
    platform: 'linux',
    arch: 'x64',
    node: 'v26.15.1',
    chromium: '161.0',
    seconds: 600,
    cycles: 3,
    keys: 8430,
    resizes: 281,
    resizeEvery: 30,
    clean: true,
    startedAtMs,
    elapsedMs: 4215000,
    phases,
    private: 'do not copy',
  }
}

test('Chromium process details explain the total without changing the recovery gate', () => {
  const report: Parameters<typeof summarizeSoak>[0] = fixture()
  assert.equal(summarizeSoak(report).run.chromium, undefined)
  for (const phase of report.phases) {
    for (const s of phase.samples) {
      const shift = phase.cycle * 24 * 1024
      s.chromiumKiB = {
        main: 80 * 1024 - shift,
        renderer: 100 * 1024 + shift,
        gpu: 0,
        other: 20 * 1024,
      }
    }
  }
  const { run, markdown } = summarizeSoak(report)
  assert.deepEqual(run.investigate, [])
  const renderer = run.chromium!.find((m) => m.name === 'renderer')!
  assert.deepEqual(renderer.recoveryKiB, [124 * 1024, 148 * 1024, 172 * 1024])
  assert.equal(renderer.deltaKiB, 48 * 1024)
  assert.match(markdown, /renderer.*124\.0.*148\.0.*172\.0.*48\.0/)
  const last = report.phases[7]!.samples.at(-1)!
  last.chromiumKiB!.gpu++
  assert.throws(() => summarizeSoak(report), /Chromium/)
  last.chromiumKiB!.gpu = -1
  last.chromiumKiB!.main++
  assert.throws(() => summarizeSoak(report), /Chromium/)
  delete last.chromiumKiB
  assert.throws(() => summarizeSoak(report), /Chromium/)
})

test('recovery medians use the last minute and the larger of 16 MiB or 10%', () => {
  const input = fixture()
  for (const s of input.phases[7]!.samples) {
    s.rssKiB.runner += 16 * 1024
    s.rssKiB.browser += 20 * 1024
    s.rssKiB.manager += 17 * 1024
    if (s.atMs < input.phases[7]!.endMs - 60000) s.rssKiB.runner = 300 * 1024
  }
  input.phases[7]!.samples.at(-1)!.rssKiB.browser = 500 * 1024
  const summary = summarizeSoak(input)
  assert.deepEqual(summary.investigate, ['manager'])
  assert.match(summary.markdown, /browser .*500\.0.*200\.0.*220\.0/)
  assert.match(summary.markdown, /runner .*300\.0.*100\.0.*116\.0/)
  assert.doesNotMatch(summary.markdown, /do not copy/)
  for (const s of input.phases[7]!.samples) s.rssKiB.browser++
  assert.ok(summarizeSoak(input).investigate.includes('browser'))
})

test('latency applies independently to every output phase, strictly below 75 ms', () => {
  const input = fixture()
  input.phases[1]!.latencyMs.p95 = 80
  assert.deepEqual(summarizeSoak(input).investigate, [])
  input.phases[4]!.latencyMs.p95 = 75
  assert.deepEqual(summarizeSoak(input).investigate, ['output 2'])
})

test('short, incomplete and inconsistent reports cannot pass the candidate comparison', () => {
  for (const change of [
    (r: ReturnType<typeof fixture>) => (r.seconds = 60),
    (r: ReturnType<typeof fixture>) => r.phases.pop(),
    (r: ReturnType<typeof fixture>) => r.phases.reverse(),
    (r: ReturnType<typeof fixture>) => r.phases[7]!.samples.splice(-10),
    (r: ReturnType<typeof fixture>) =>
      (r.phases[3]!.samples[0]!.rssKiB.runner = NaN),
    (r: ReturnType<typeof fixture>) => (r.phases[4]!.outputSnapshots = 0),
    (r: ReturnType<typeof fixture>) => r.keys--,
    (r: ReturnType<typeof fixture>) => (r.phases[1]!.latencyMs.p95 = 101),
    (r: ReturnType<typeof fixture>) => (r.phases[1]!.startMs = NaN),
    (r: ReturnType<typeof fixture>) => (r.phases[3]!.samples[1]!.load1 = -1),
    (r: ReturnType<typeof fixture>) => (r.resizeEvery = 100),
    (r: ReturnType<typeof fixture>) => {
      r.phases[2]!.resizes--
      r.resizes--
    },
    (r: ReturnType<typeof fixture>) => {
      r.phases[2]!.resizes++
      r.phases[1]!.resizes--
    },
    (r: ReturnType<typeof fixture>) => {
      r.phases[2]!.latencyMs.count = 0
      r.keys -= 1200
    },
    (r: ReturnType<typeof fixture>) => Object.assign(r, { interrupted: true }),
    (r: ReturnType<typeof fixture>) => (r.revision = '/private/path'),
  ]) {
    const report = fixture()
    change(report)
    assert.throws(() => summarizeSoak(report))
  }
})

function second() {
  const report = fixture(20000000)
  report.phases[0]!.samples[0]!.load1 = 1.5
  return report
}

test('host soak accepts only an explicit canonical concurrency from 1 to 10', () => {
  assert.equal(settings([]).parallelJobs, undefined)
  for (const n of [1, 2, 9, 10])
    assert.equal(settings([], String(n)).parallelJobs, n)
  for (const bad of ['', '0', '11', '2.5', '01', '+1', '1e1', '2 ', '\n3'])
    assert.throws(() => settings([], bad), /POTTY_SOAK_JOBS/)
})

test('concurrent soaks keep measurements and flags but exclude acceptance', () => {
  const first = { ...fixture(), parallelJobs: 3, parallelRunId: 'run-aB1234' }
  const repeat = {
    ...first,
    phases: fixture().phases,
    parallelRunId: 'run-cD5678',
  }
  const result = compareSoaks(first, repeat)
  assert.equal(result.build.parallelJobs, 3)
  assert.equal(result.build.diagnostic, true)
  assert.equal(result.flagged, false)
  assert.equal(result.runs[1]!.outputs[0]!.keys, 1200)
  assert.match(result.markdown, /diagnostic.*3 jobs/i)
  assert.match(result.markdown, /Exclude from acceptance/)
  assert.doesNotMatch(result.markdown, /Both runs met|Within the proposed/)
  assert.doesNotMatch(JSON.stringify(result), /run-aB1234|run-cD5678/)
  repeat.phases[2]!.latencyMs.p95 = 75
  for (const r of [first, repeat])
    for (const s of r.phases[7]!.samples) s.rssKiB.runner += 17 * 1024
  const flagged = compareSoaks(first, repeat)
  assert.equal(flagged.flagged, true)
  assert.deepEqual(flagged.repeatedGrowth, ['runner'])
  assert.deepEqual(flagged.runs[1]!.investigate, ['output 1', 'runner'])
  assert.match(flagged.markdown, /diagnostic.*3 jobs/i)
  assert.doesNotMatch(flagged.markdown, /before accepting/)
})

test('only distinct concurrent fixtures at equal concurrency may overlap', () => {
  const first = { ...fixture(), parallelJobs: 2, parallelRunId: 'run-aB1234' }
  const repeat = { ...second(), parallelJobs: 2, parallelRunId: 'run-cD5678' }
  assert.throws(() => compareSoaks(first, structuredClone(first)), /Duplicate/)
  assert.throws(() =>
    compareSoaks(first, { ...repeat, parallelRunId: first.parallelRunId }),
  )
  assert.throws(() => compareSoaks(first, { ...repeat, parallelJobs: 3 }))
  assert.throws(() => compareSoaks(first, second()))
  assert.throws(() => compareSoaks({ ...fixture(), parallelJobs: 1 }, repeat))
  const single = { ...fixture(), parallelJobs: 1 }
  assert.throws(() => compareSoaks(single, fixture()), /overlapping/)
  assert.match(compareSoaks(single, second()).markdown, /Both runs met/)
  for (const parallelJobs of [0, -1, 1.1, 11, NaN, Infinity, '2', null]) {
    const invalid = fixture()
    Object.assign(invalid, { parallelJobs })
    assert.throws(() => summarizeSoak(invalid))
  }
  for (const parallelRunId of [undefined, '', '/private/file', 'run-not-valid'])
    assert.throws(() => summarizeSoak({ ...first, parallelRunId }))
  assert.throws(() => summarizeSoak({ ...first, parallelJobs: 1 }))
  assert.throws(() => summarizeSoak({ ...first, parallelJobs: undefined }))
})

test('pairing distinguishes repeated component growth from single excursions', () => {
  const first = fixture(),
    repeat = second()
  for (const r of [first, repeat]) {
    for (const s of r.phases[7]!.samples) s.rssKiB.runner += 16 * 1024 + 1
  }
  for (const s of first.phases[7]!.samples) s.rssKiB.browser += 21 * 1024
  repeat.phases[2]!.latencyMs.p95 = 75
  Object.assign(repeat.phases[2]!.latencyMs, { private: 'do not copy' })
  const result = compareSoaks(first, repeat)
  assert.deepEqual(result.repeatedGrowth, ['runner'])
  assert.deepEqual(
    result.runs.map((r) => r.investigate),
    [
      ['browser', 'runner'],
      ['output 1', 'runner'],
    ],
  )
  assert.equal(result.runs[1]!.maxLoad1, 1.5)
  assert.equal(result.runs[1]!.outputs[0]!.max, 100)
  assert.equal(result.runs[0]!.memory[1]!.deltaKiB, 16 * 1024 + 1)
  assert.doesNotMatch(JSON.stringify(result), /do not copy/)
  assert.match(result.markdown, /Repeated recovery growth.*runner/)
  assert.match(result.markdown, /75\.00/)
})

test('DevTools diagnostics require complete counters and cannot be paired across drivers', () => {
  const withProbe = (devtools: string, r = fixture()) =>
    Object.assign(r, {
      devtools,
      responses: {
        send: 17200,
        next: 8500,
        list: 1400,
        encodedBytes: 50000000,
      },
    })
  const a = withProbe('default')
  const b = withProbe('bounded', second())
  assert.throws(() => compareSoaks(a, b))
  assert.throws(() => compareSoaks(fixture(), b))
  const result = compareSoaks(a, withProbe('default', second()))
  assert.match(result.markdown, /diagnostic.*default/i)
  assert.match(result.markdown, /17[,.]?200/)
  assert.doesNotMatch(result.markdown, /Both runs met/)
  const pair = { ...a, parallelJobs: 2, parallelRunId: 'run-aB1234' }
  const concurrent = summarizeSoak(pair)
  assert.match(concurrent.markdown, /diagnostic.*2 jobs/i)
  assert.match(concurrent.markdown, /DevTools diagnostic.*default/)
  assert.equal(concurrent.run.responses?.encodedBytes, 50000000)
  assert.throws(() => compareSoaks(pair, withProbe('default', second())))
  assert.throws(() =>
    compareSoaks(pair, { ...b, parallelJobs: 2, parallelRunId: 'run-cD5678' }),
  )
  assert.throws(() => summarizeSoak(withProbe('unknown')))
  assert.throws(() => summarizeSoak({ ...a, responses: undefined }))
  for (const field of Object.keys(a.responses)) {
    assert.throws(() =>
      summarizeSoak({ ...a, responses: { ...a.responses, [field]: 0 } }),
    )
  }
  assert.throws(() => summarizeSoak({ ...a, devtools: undefined }))
})

test('a passing repeat cannot erase a failed first run', () => {
  const first = fixture(),
    repeat = second()
  assert.equal(compareSoaks(first, repeat).flagged, false)
  first.phases[6]!.latencyMs.p95 = 75
  assert.equal(compareSoaks(first, repeat).flagged, true)
  assert.equal(compareSoaks(second(), first).flagged, true)
})

test('only two distinct, clean, non-overlapping runs on the same build can be paired', () => {
  const first = fixture()
  for (const change of [
    (r: ReturnType<typeof fixture>) => (r.clean = false),
    (r: ReturnType<typeof fixture>) => Reflect.deleteProperty(r, 'clean'),
    (r: ReturnType<typeof fixture>) => Reflect.deleteProperty(r, 'startedAtMs'),
    (r: ReturnType<typeof fixture>) =>
      (r.startedAtMs = first.startedAtMs + first.elapsedMs - 1),
    (r: ReturnType<typeof fixture>) => (r.revision = 'b'.repeat(40)),
    (r: ReturnType<typeof fixture>) => (r.platform = 'darwin'),
    (r: ReturnType<typeof fixture>) => (r.arch = 'arm64'),
    (r: ReturnType<typeof fixture>) => (r.node = '26.15.2'),
    (r: ReturnType<typeof fixture>) => (r.chromium = '161.0.1'),
    (r: ReturnType<typeof fixture>) => Object.assign(r, { interrupted: true }),
  ]) {
    const repeat = second()
    change(repeat)
    assert.throws(() => compareSoaks(first, repeat))
    assert.throws(() => compareSoaks(repeat, first))
  }
  assert.throws(() => compareSoaks(first, structuredClone(first)))
})

test('paired runs exclude setup and reject overlap through the last measured millisecond', () => {
  const timeOrigin = 10000000
  let now = 2000.4 // Fixture, gateway and browser setup before measurement.
  const clock = startMeasurement({ timeOrigin, now: () => now })
  const first = fixture(clock.startedAtMs)
  assert.equal(first.startedAtMs, timeOrigin + 2000)
  // Round the endpoints once. Rounding the interval would lose a millisecond.
  now += first.elapsedMs - 0.6
  assert.equal(clock.elapsed(), first.elapsedMs)
  const repeat = fixture(Math.round(timeOrigin + now) - 1)
  assert.throws(() => compareSoaks(first, repeat), /overlapping/)
  repeat.startedAtMs++
  assert.equal(compareSoaks(first, repeat).flagged, false)
})

test('a single historical report still works without capture dates or clean flags', () => {
  const report = fixture()
  Reflect.deleteProperty(report, 'clean')
  Reflect.deleteProperty(report, 'startedAtMs')
  assert.deepEqual(summarizeSoak(report).investigate, [])
})

test('the reporting command emits only measured values and returns a failing status when flagged', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pt-pair-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const f = join(dir, 'a.json'),
    s = join(dir, 'b.json')
  const report = fixture()
  writeFileSync(f, JSON.stringify(report))
  writeFileSync(s, JSON.stringify(second()))
  const cmd = fileURLToPath(new URL('./soak-report.ts', import.meta.url))
  const run = (...paths: string[]) =>
    spawnSync(process.execPath, [cmd, ...paths], { encoding: 'utf8' })
  assert.equal(run(f).status, 0)
  assert.equal(run(f, f).status, 1)
  report.phases[4]!.latencyMs.p95 = 75
  writeFileSync(f, JSON.stringify(report))
  assert.equal(run(f).status, 1)
  const result = run('--json', f, s)
  assert.equal(result.status, 1)
  const data = JSON.parse(result.stdout)
  assert.equal(data.flagged, true)
  assert.equal(data.runs.length, 2)
  assert.doesNotMatch(
    result.stdout,
    /startedAtMs|markdown|do not copy|pt-pair-/,
  )
})

test('host memory coverage includes the gap between output and recovery', () => {
  const report = fixture()
  report.phases[2]!.samples.pop()
  const recovery = report.phases[3]!.samples
  recovery.shift()
  // Five seconds on either side of the transition is exactly within budget.
  summarizeSoak(report)
  recovery[0]!.atMs++
  assert.throws(() => summarizeSoak(report), /Gap in memory samples/)
})

test('the host frame count and longest gap must cover the output window', () => {
  const report: Parameters<typeof summarizeSoak>[0] = fixture()
  const phase = report.phases[2]!
  phase.outputSnapshots = 59
  phase.maxOutputGapMs = 10000
  summarizeSoak(report)
  // 59 frames allow 60 gaps, including the phase edges.
  phase.outputSnapshots--
  assert.throws(() => summarizeSoak(report), /output/)
  phase.outputSnapshots = 59
  phase.maxOutputGapMs = 9999
  assert.throws(() => summarizeSoak(report), /output/)
})
