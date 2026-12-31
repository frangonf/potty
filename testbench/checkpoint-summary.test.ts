import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkpointSummary } from './checkpoint-summary.ts'

function report() {
  const samples = Array.from({ length: 10 }, (_, i) => ({
    ordinal: i + 1,
    count: Math.min(i + 1, 3),
    evicted: i < 3 ? 0 : 1,
    saveMs: i + 10,
    payloadBytes: 12,
    retainedBytes: 12 * Math.min(i + 1, 3),
    rendererRssKiB: 300 + i,
    output: 'private',
  }))
  return {
    samples,
    bootMs: 200,
    maxEntries: 3,
    maxBytes: 64 * 1024 * 1024,
    peakRssKiB: 340,
    restores: [
      { code: 0, firstCommandMs: 46 },
      { code: 1, firstCommandMs: 51 },
    ],
    background: {
      rejected: [
        { ordinal: 2, skipped: 'files' },
        { ordinal: 4, skipped: 'output' },
      ],
      resumedCode: 0,
    },
  }
}

test('checkpoint summaries expose only measurements for matching histories', () => {
  const result = checkpointSummary(report(), report())
  assert.equal(result.node.peakRssKiB, 340)
  assert.deepEqual(result.chromium.saveMs, [10, 19])
  assert.deepEqual(result.chromium.firstCommandMs, [46, 51])
  assert.equal(result.chromium.maxSavedRendererRssKiB, 309)
  assert.equal(result.chromium.maxRetainedBytes, 36)
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

test('incomplete history, mismatched forks or a missing refusal cannot pass the comparison', () => {
  for (const change of [
    (r: ReturnType<typeof report>) => r.samples.pop(),
    (r: ReturnType<typeof report>) => {
      r.samples[1]!.ordinal++
    },
    (r: ReturnType<typeof report>) => {
      r.samples[4]!.evicted = 0
    },
    (r: ReturnType<typeof report>) => {
      r.samples[4]!.retainedBytes++
    },
    (r: ReturnType<typeof report>) => {
      r.samples[4]!.saveMs = NaN
    },
    (r: ReturnType<typeof report>) => {
      r.restores[1]!.code = 0
    },
    (r: ReturnType<typeof report>) => {
      r.background.rejected.pop()
    },
    (r: ReturnType<typeof report>) => {
      r.samples[1]!.rendererRssKiB = 0
    },
  ]) {
    const changed = report()
    change(changed)
    assert.throws(() => checkpointSummary(report(), changed))
  }
})
