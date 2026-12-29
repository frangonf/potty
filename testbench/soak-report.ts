// Summarize only the 3 x 600 s profile from docs/performance.md. The soak
// runner writes its report after all acknowledgements and drain checks pass.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const components = [
  'browser',
  'runner',
  'manager',
  'interactiveWorker',
  'outputWorker',
] as const
type Sample = {
  atMs: number
  rssKiB: Record<(typeof components)[number], number>
}
type Report = {
  revision: string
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
    latencyMs: {
      count: number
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

export function summarizeSoak(r: Report) {
  assert(!('interrupted' in r), 'Incomplete soak')
  assert(
    r.seconds === 600 && r.cycles === 3,
    'Expected --seconds 600 --cycles 3',
  )
  assert.match(r.revision, /^[a-f0-9]{40}$/)
  for (const label of [r.node, r.chromium, r.platform, r.arch])
    assert.match(label, /^[a-zA-Z0-9.-]{1,32}$/)
  assert(Number.isSafeInteger(r.elapsedMs) && r.elapsedMs > 0)
  const order = [
    'warmup',
    'control',
    'output',
    'recovery',
    'output',
    'recovery',
    'output',
    'recovery',
  ]
  assert.equal(r.phases.length, order.length)
  const investigate: string[] = []
  const rows: string[] = []
  let keys = 0,
    resizes = 0,
    end = 0
  for (const [i, phase] of r.phases.entries()) {
    const { kind, cycle, latencyMs, startMs, endMs, samples } = phase
    assert(kind === order[i] && cycle === Math.floor(i / 2), 'Unexpected phase')
    assert(startMs >= end && endMs - startMs >= (i ? 600000 : 15000))
    end = endMs
    assert(Number.isSafeInteger(latencyMs.count) && latencyMs.count > 0)
    assert(Number.isSafeInteger(phase.resizes) && phase.resizes >= 0)
    keys += latencyMs.count
    resizes += phase.resizes
    const timings = [latencyMs.p95, latencyMs.first120p95, latencyMs.last120p95]
    assert(timings.every((v) => Number.isFinite(v) && v >= 0))
    let previous = startMs
    for (const { atMs, rssKiB } of samples) {
      // The runner polls every five seconds. Reject missing windows.
      assert(
        atMs >= previous && atMs <= endMs && atMs - previous <= 10000,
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
      if (latencyMs.p95 >= 75) investigate.push('output ' + cycle)
      rows.push(
        '| ' +
          [
            cycle,
            latencyMs.count,
            phase.outputSnapshots,
            ...timings.map((v) => v.toFixed(2)),
          ].join(' | ') +
          ' |',
      )
    }
  }
  assert(
    keys === r.keys && resizes === r.resizes && end <= r.elapsedMs,
    'Inconsistent totals',
  )
  const control = r.phases[1]!.samples
  const recovery = r.phases.filter((p) => p.kind === 'recovery')
  const all = r.phases.flatMap((p) => p.samples)
  const memory = components.map((name) => {
    const rss = (s: Sample) => s.rssKiB[name]
    const medians = recovery.map((p) =>
      median(p.samples.filter((s) => s.atMs >= p.endMs - 60000).map(rss)),
    )
    const delta = medians[2]! - medians[0]!
    const limit = Math.max(16 * 1024, medians[0]! / 10)
    if (delta > limit) investigate.push(name)
    const values = [
      rss(control[0]!),
      rss(control.at(-1)!),
      Math.max(...all.map(rss)),
      ...medians,
      delta,
      limit,
    ]
    return (
      '| ' +
      [name, ...values.map((v) => (v / 1024).toFixed(1))].join(' | ') +
      ' |'
    )
  })
  const markdown = [
    '### Browser soak',
    '',
    `Revision \`${r.revision}\` on ${r.platform} ${r.arch}, Node ${r.node}, Chromium ${r.chromium}.`,
    `${keys} acknowledgements and ${resizes} resizes in ${(r.elapsedMs / 1000).toFixed(1)} seconds.`,
    '',
    '| Output cycle | Keys | Snapshots | p95 ms | First 120 p95 ms | Last 120 p95 ms |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows,
    '',
    'RSS in MiB. Recovery columns use the median of the final minute.',
    '',
    '| Component | Idle start | Idle end | Peak | Recovery 1 | Recovery 2 | Recovery 3 | Change | Limit |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...memory,
    '',
    investigate.length
      ? 'Investigate ' + investigate.join(', ') + '.'
      : 'Within the proposed soak budgets.',
  ].join('\n')
  return { markdown, investigate }
}

if (import.meta.main) {
  if (process.argv.length !== 3)
    throw Error('Usage: pnpm report:soak SOAK_JSON')
  const result = summarizeSoak(
    JSON.parse(readFileSync(process.argv[2]!, 'utf8')),
  )
  console.log(result.markdown)
  if (result.investigate.length) process.exitCode = 1
}
