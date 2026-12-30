// Summarize only the 3 x 600 s profile from docs/performance.md. The soak
// runner writes its report after all acknowledgements and drain checks pass.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { validateSoakJobs } from './soak-jobs.ts'
import { coversOutput } from './soak-output.ts'

const components = [
  'browser',
  'runner',
  'manager',
  'interactiveWorker',
  'outputWorker',
] as const
const browserGroups = ['main', 'renderer', 'gpu', 'other'] as const
type Sample = {
  chromiumKiB?: Record<(typeof browserGroups)[number], number>
  atMs: number
  load1?: number
  rssKiB: Record<(typeof components)[number], number>
}
type Report = {
  revision: string
  parallelJobs?: number
  parallelRunId?: string
  devtools?: string
  responses?: { send: number; next: number; list: number; encodedBytes: number }
  clean?: boolean
  startedAtMs?: number
  resizeEvery: number
  node: string
  chromium: string
  platform: string
  arch: string
  seconds: number
  cycles: number
  elapsedMs: number
  keys: number
  resizes: number
  phases: {
    kind: string
    cycle: number
    startMs: number
    endMs: number
    resizes: number
    outputSnapshots: number
    maxOutputGapMs?: number
    latencyMs: {
      count: number
      p50: number
      max: number
      p95: number
      first120p95: number
      last120p95: number
    }
    samples: Sample[]
  }[]
}

function median(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b)
  const n = sorted.length
  assert(n > 0)
  return (sorted[Math.floor((n - 1) / 2)]! + sorted[Math.floor(n / 2)]!) / 2
}

// Matrix children include smoke runs. Apply the same structural checks to
// every profile before reading a budget or recording a completion.
export function validateHostRun(r: Report, requireProgress = true) {
  assert(!('interrupted' in r), 'Incomplete soak')
  const { devtools, responses, parallelJobs, parallelRunId } = r
  validateSoakJobs(parallelJobs)
  const parallel = (parallelJobs ?? 1) > 1
  const diagnostic = parallel || devtools !== undefined
  assert(
    parallel
      ? typeof parallelRunId === 'string' &&
          /^run-[a-zA-Z0-9]{6}$/.test(parallelRunId)
      : parallelRunId === undefined,
    'Invalid parallel fixture identity',
  )
  assert(
    devtools === undefined ||
      devtools === 'default' ||
      devtools === 'bounded' ||
      devtools === 'off',
    'Invalid browser driver',
  )
  assert(
    (devtools === undefined) === (responses === undefined),
    'Unexpected diagnostic counters',
  )
  if (responses !== undefined) {
    assert(
      responses &&
        [
          responses.send,
          responses.next,
          responses.list,
          responses.encodedBytes,
        ].every((n) => Number.isSafeInteger(n) && n > 0),
      'Invalid recording counts',
    )
  }
  assert(
    Number.isInteger(r.seconds) &&
      r.seconds >= 2 &&
      r.seconds <= 3600 &&
      Number.isInteger(r.cycles) &&
      r.cycles >= 1 &&
      r.cycles <= 10,
    'Invalid host profile',
  )
  assert(
    typeof r.revision === 'string' && /^[a-f0-9]{40}$/.test(r.revision),
    'Invalid revision',
  )
  assert(r.resizeEvery === Math.min(30, r.seconds), 'Invalid resize cadence')
  for (const label of [r.node, r.chromium, r.platform, r.arch])
    assert(
      typeof label === 'string' && /^[a-zA-Z0-9.-]{1,32}$/.test(label),
      'Invalid build label',
    )
  assert(Number.isSafeInteger(r.elapsedMs) && r.elapsedMs > 0)
  const order = [
    'warmup',
    'control',
    ...Array.from({ length: r.cycles }, () => ['output', 'recovery']).flat(),
  ]
  assert.equal(r.phases.length, order.length)
  const investigate: string[] = []
  const outputs: {
    cycle: number
    keys: number
    snapshots: number
    maxOutputGapMs?: number
    p95: number
    first120p95: number
    last120p95: number
    max: number
  }[] = []
  let maxLoad1: number | undefined
  let keys = 0,
    resizes = 0,
    previous = 0,
    end = 0
  for (const [i, phase] of r.phases.entries()) {
    const { kind, cycle, latencyMs, startMs, endMs, samples } = phase
    assert(kind === order[i] && cycle === Math.floor(i / 2), 'Unexpected phase')
    assert(
      Number.isSafeInteger(startMs) &&
        Number.isSafeInteger(endMs) &&
        startMs >= end &&
        startMs - end <= 10000 &&
        endMs - startMs >= 1000 * (i ? r.seconds : Math.min(r.seconds, 15)),
      'Invalid phase timing',
    )
    end = endMs
    assert(
      Number.isSafeInteger(latencyMs.count) &&
        latencyMs.count >= (i ? Math.max(1, Math.floor(r.seconds / 5)) : 1),
    )
    assert(Number.isSafeInteger(phase.resizes) && phase.resizes >= 0)
    keys += latencyMs.count
    resizes += phase.resizes
    assert(
      resizes === Math.floor(keys / r.resizeEvery),
      'Missing or unexpected grid change',
    )
    const { p50, p95, max, first120p95, last120p95 } = latencyMs
    assert(
      [p50, p95, max, first120p95, last120p95].every(
        (v) => Number.isFinite(v) && v >= 0 && v <= max,
      ) && p50 <= p95,
      'Invalid latency summary',
    )
    assert(
      Array.isArray(samples) && samples.length > 0,
      'Missing phase samples',
    )
    for (const { atMs, rssKiB, load1 } of samples) {
      if (load1 !== undefined) {
        assert(Number.isFinite(load1) && load1 >= 0, 'Invalid load sample')
        maxLoad1 = Math.max(maxLoad1 ?? 0, load1)
      }
      // The runner polls every five seconds. Reject missing windows.
      assert(
        Number.isSafeInteger(atMs) &&
          atMs >= startMs &&
          atMs >= previous &&
          atMs <= endMs &&
          atMs - previous <= 10000,
        'Gap in memory samples',
      )
      previous = atMs
      for (const name of components)
        assert(Number.isFinite(rssKiB[name]) && rssKiB[name] > 0)
    }
    assert(endMs - previous <= 10000, 'Missing end of phase')
    if (kind === 'output') {
      assert(
        Number.isSafeInteger(phase.outputSnapshots) &&
          phase.outputSnapshots > 1,
      )
      const gap = phase.maxOutputGapMs
      if (requireProgress || gap !== undefined) {
        assert(
          coversOutput(phase.outputSnapshots, gap, r.seconds),
          'Missing or stalled output',
        )
      }
      if (latencyMs.p95 >= 75) investigate.push('output ' + cycle)
      outputs.push({
        cycle,
        keys: latencyMs.count,
        snapshots: phase.outputSnapshots,
        ...(gap === undefined ? {} : { maxOutputGapMs: gap }),
        p95,
        first120p95,
        last120p95,
        max,
      })
    }
  }
  assert(
    keys === r.keys && resizes === r.resizes && end <= r.elapsedMs,
    'Inconsistent totals',
  )
  const all = r.phases.flatMap((p) => p.samples)
  // Older reports have just the total. If present, each breakdown must
  // account for exactly that sample. Only the aggregate affects acceptance.
  const detailed = all.some((s) => s.chromiumKiB !== undefined)
  if (detailed)
    for (const { chromiumKiB, rssKiB } of all) {
      assert(chromiumKiB, 'Missing Chromium memory details')
      const values = browserGroups.map((group) => chromiumKiB[group])
      assert(
        values.every((n) => Number.isSafeInteger(n) && n >= 0) &&
          values.reduce((a, b) => a + b, 0) === rssKiB.browser,
        'Invalid Chromium memory details',
      )
    }

  return {
    all,
    detailed,
    parallel,
    diagnostic,
    investigate,
    keys,
    resizes,
    outputs,
    maxLoad1,
  }
}

export function summarizeSoak(r: Report) {
  assert(
    r.seconds === 600 && r.cycles === 3,
    'Expected --seconds 600 --cycles 3',
  )
  // Historical reports predate the continuous output clock.
  const {
    all,
    detailed,
    parallel,
    diagnostic,
    investigate,
    keys,
    resizes,
    outputs,
    maxLoad1,
  } = validateHostRun(r, false)
  const { devtools, responses, parallelJobs } = r
  const control = r.phases[1]!.samples
  const recovery = r.phases.filter((p) => p.kind === 'recovery')
  function trend(name: string, rss: (s: Sample) => number) {
    const medians = recovery.map((p) =>
      median(p.samples.filter((s) => s.atMs >= p.endMs - 60000).map(rss)),
    )
    return {
      name,
      idleStartKiB: rss(control[0]!),
      idleEndKiB: rss(control.at(-1)!),
      peakKiB: Math.max(...all.map(rss)),
      recoveryKiB: medians,
      deltaKiB: medians[2]! - medians[0]!,
    }
  }
  const memory = components.map((name) => {
    const m = trend(name, (s) => s.rssKiB[name])
    const limitKiB = Math.max(16 * 1024, m.recoveryKiB[0]! / 10)
    if (m.deltaKiB > limitKiB) investigate.push(name)
    return { ...m, limitKiB }
  })

  const chromiumDetails = detailed
    ? browserGroups.map((name) => trend(name, (s) => s.chromiumKiB![name]))
    : undefined
  const { revision, platform, arch, node, chromium, elapsedMs } = r
  const build = {
    revision,
    platform,
    arch,
    node,
    chromium,
    ...(devtools ? { devtools } : {}),
    ...(parallelJobs === undefined ? {} : { parallelJobs }),
    ...(diagnostic ? { diagnostic: true } : {}),
  }
  const run = {
    elapsedMs,
    keys,
    resizes,
    outputs,
    memory,
    chromium: chromiumDetails,
    ...(responses
      ? {
          responses: {
            send: responses.send,
            next: responses.next,
            list: responses.list,
            encodedBytes: responses.encodedBytes,
          },
        }
      : {}),
    maxLoad1,
    investigate,
  }
  const row = (values: (string | number)[]) => '| ' + values.join(' | ') + ' |'
  const markdown = [
    '### Browser soak',
    ...(parallel
      ? [
          '',
          'Parallel diagnostic · ' +
            parallelJobs +
            ' jobs. Exclude from acceptance.',
        ]
      : []),
    ...(responses
      ? [
          '',
          'DevTools diagnostic · ' +
            devtools +
            ' recording. Exclude from acceptance.',
          responses.send +
            ' input, ' +
            responses.next +
            ' poll and ' +
            responses.list +
            ' list responses. ' +
            responses.encodedBytes +
            ' encoded body bytes across those responses.',
        ]
      : []),
    '',
    `Revision \`${r.revision}\` on ${r.platform} ${r.arch}, Node ${r.node}, Chromium ${r.chromium}.`,
    `${keys} acknowledgements and ${resizes} resizes in ${(r.elapsedMs / 1000).toFixed(1)} seconds.`,
    '',
    '| Output cycle | Keys | Snapshots | p95 ms | First 120 p95 ms | Last 120 p95 ms | Max ms |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...outputs.map((o) =>
      row([
        o.cycle,
        o.keys,
        o.snapshots,
        ...[o.p95, o.first120p95, o.last120p95, o.max].map((v) => v.toFixed(2)),
      ]),
    ),
    '',
    'RSS in MiB. Recovery columns use the median of the final minute.',
    '',
    '| Component | Idle start | Idle end | Peak | Recovery 1 | Recovery 2 | Recovery 3 | Change | Limit |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...memory.map((m) =>
      row([
        m.name,
        ...[
          m.idleStartKiB,
          m.idleEndKiB,
          m.peakKiB,
          ...m.recoveryKiB,
          m.deltaKiB,
          m.limitKiB,
        ].map((v) => (v / 1024).toFixed(1)),
      ]),
    ),
    ...(chromiumDetails
      ? [
          '',
          'Chromium process groups in MiB. Only the total above has a budget.',
          '',
          '| Group | Idle start | Idle end | Peak | Recovery 1 | Recovery 2 | Recovery 3 | Change |',
          '| --- | --- | --- | --- | --- | --- | --- | --- |',
          ...chromiumDetails.map((m) =>
            row([
              m.name,
              ...[
                m.idleStartKiB,
                m.idleEndKiB,
                m.peakKiB,
                ...m.recoveryKiB,
                m.deltaKiB,
              ].map((v) => (v / 1024).toFixed(1)),
            ]),
          ),
        ]
      : []),
    ...(maxLoad1 === undefined
      ? []
      : [
          '',
          'Highest one-minute load average sampled was ' +
            maxLoad1.toFixed(2) +
            '.',
        ]),
    '',
    investigate.length
      ? 'Investigate ' + investigate.join(', ') + '.'
      : diagnostic
        ? 'No diagnostic threshold exceeded.'
        : 'Within the proposed soak budgets.',
  ].join('\n')
  return { markdown, investigate, build, run }
}

// Compare independent measurements. This checks runner metadata, not host
// identity, idle conditions or authenticity of the local report files.
export function compareSoaks(first: Report, repeat: Report) {
  const [a, b] = [summarizeSoak(first), summarizeSoak(repeat)]
  // An unmarked historical report represents a standalone run.
  const identity = ({ build }: typeof a) => ({
    ...build,
    parallelJobs: build.parallelJobs ?? 1,
  })
  assert.deepEqual(
    identity(a),
    identity(b),
    'Use identical revisions, runtimes, platforms and concurrency',
  )
  function start(r: Report) {
    assert(r.clean === true, 'Repeat from a clean checkout')
    const time = r.startedAtMs
    assert(
      time !== undefined && Number.isSafeInteger(time) && time > 0,
      'Missing start time',
    )
    return time
  }
  const t1 = start(first),
    t2 = start(repeat)
  if (first.parallelRunId !== undefined)
    assert.notEqual(
      first.parallelRunId,
      repeat.parallelRunId,
      'Duplicate parallel run',
    )
  else
    assert(
      t1 + first.elapsedMs <= t2 || t2 + repeat.elapsedMs <= t1,
      'Duplicate or overlapping runs',
    )
  const runs = [a.run, b.run]
  const flagged = runs.some((r) => r.investigate.length > 0)
  const repeatedGrowth = components.filter((c) =>
    runs.every((r) => r.investigate.includes(c)),
  )
  const markdown = [
    a.markdown,
    b.markdown,
    repeatedGrowth.length
      ? 'Repeated recovery growth above budget for ' +
        repeatedGrowth.join(', ') +
        (a.build.diagnostic ? '.' : '. Profile before accepting.')
      : flagged
        ? 'Investigate the flagged measurements. A second run cannot clear the first.'
        : a.build.diagnostic
          ? 'Diagnostic comparison only. Keep the standard soak result separate.'
          : 'Both runs met the proposed soak budgets. Verify host and idle conditions separately.',
  ].join('\n\n')
  return { markdown, build: a.build, runs, repeatedGrowth, flagged }
}

if (import.meta.main) {
  const { values, positionals: paths } = parseArgs({
    options: { json: { type: 'boolean' } },
    allowPositionals: true,
  })
  if (paths.length !== 1 && paths.length !== 2)
    throw Error('Usage: pnpm report:soak [--json] SOAK_JSON [REPEAT_JSON]')
  const read = (file: string): Report => JSON.parse(readFileSync(file, 'utf8'))
  const first = read(paths[0]!)
  const result =
    paths[1] === undefined
      ? summarizeSoak(first)
      : compareSoaks(first, read(paths[1]))
  const { markdown, ...data } = result
  console.log(values.json ? JSON.stringify(data, null, 2) : markdown)
  if ('flagged' in data ? data.flagged : data.investigate.length)
    process.exitCode = 1
}
