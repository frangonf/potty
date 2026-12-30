import assert from 'node:assert/strict'
import type { browserMemory } from './browser-memory.ts'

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
  endMs: number
  samples: Sample[]
  latencyMs: { p95: number }
}

// Internal summary for completed 3 x 600 second runs only. Renderer RSS
// includes both the page and its dedicated worker. Never add it a second
// time to the browser total or mix guest RAM with process RSS.
export function guestTrend(phases: GuestPhase[]) {
  const recoveries = phases.filter((p) => p.kind === 'recovery')
  const outputs = phases.filter((p) => p.kind === 'output')
  for (const series of [outputs, recoveries])
    assert.deepEqual(
      series.map((p) => p.cycle),
      [1, 2, 3],
    )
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
