import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  guestTrend,
  guestProgress,
  type GuestPhase,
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

function recovery(cycle: number, rendererMiB: number): GuestPhase {
  const endMs = cycle * 1_200_000
  return {
    kind: 'recovery',
    cycle,
    endMs,
    samples: [
      [-60_001, 400],
      [-60_000, rendererMiB - 1],
      [-45_000, rendererMiB + 1],
      [-30_000, rendererMiB + 5],
      [-10_000, rendererMiB - 2],
    ].map(([offset, memory]) => ({
      atMs: endMs + offset!,
      runnerKiB: 102_400,
      chromiumKiB: {
        main: 50 * 1024,
        renderer: memory! * 1024,
        gpu: 0,
        other: 0,
      },
    })),
    latencyMs: { p95: 100 },
  }
}
function profile(rendererMiB: number, p95 = 74.99) {
  return [1, 2, 3].flatMap((cycle) => {
    const phase = recovery(cycle, cycle === 3 ? rendererMiB : 200)
    return [{ ...phase, kind: 'output', latencyMs: { p95 } }, phase]
  })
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
