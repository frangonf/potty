import assert from 'node:assert/strict'
import { test } from 'node:test'
import { watchOutput } from './soak-output.ts'

function observe(start: number, frames: number[], end: number) {
  const phase = watchOutput(start)
  for (const time of frames) phase.frame(time)
  return phase.finish(end)
}

test('sustained output includes both phase boundaries and preserves submillisecond gaps', () => {
  assert.deepEqual(observe(200, [10200, 20200], 30200), {
    outputSnapshots: 2,
    maxOutputGapMs: 10000,
  })
  assert.equal(observe(10, [60.25, 61], 62).maxOutputGapMs, 50.25)
  assert.equal(observe(10, [11, 61.25], 62).maxOutputGapMs, 50.25)
  assert.equal(observe(10, [11, 12], 62.25).maxOutputGapMs, 50.25)
})

test('two bursts cannot conceal a stalled writer, including before drain', () => {
  for (const frames of [[], [10], [0, 100, 599900, 600000]])
    assert.throws(() => observe(0, frames, 600000))
  assert.throws(() => observe(0, [10000.25, 10001], 10002))
  assert.throws(() => observe(0, [1, 10001.25], 10002))
  assert.throws(() => observe(0, [1, 2], 10002.25))
  assert.throws(() => observe(0, [1], 2))
  assert.throws(() => observe(0, [], 2))
})

test('each phase needs its own frames and finite monotonic timestamps', () => {
  const first = watchOutput(0)
  first.frame(1)
  first.frame(2)
  assert.equal(first.finish(3).outputSnapshots, 2)
  assert.throws(() => watchOutput(4).finish(5))
  for (const bad of [NaN, Infinity, -Infinity, 0]) {
    assert.throws(() => observe(1, [2, bad, 3], 4))
    assert.throws(() => observe(1, [2, 3], bad))
  }
})
