import assert from 'node:assert/strict'
import { test } from 'node:test'
import { measure, stats } from './throughput.mjs'

test('nearest-rank latency quantiles preserve the samples and include the tail', () => {
  const samples = [7, 1, 6, 2, 5, 4, 3]
  assert.deepEqual(stats(samples), { count: 7, p50: 4, p95: 7, max: 7 })
  assert.equal(samples[0], 7)
  assert.throws(() => stats([]))
})
test('both placements process the same payload and validate the last frame', async () => {
  const direct = await measure('native', 'direct', 2)
  const thread = await measure('native', 'thread', 2)
  assert.equal(direct.bytes, thread.bytes)
  assert.ok(thread.bytes > 0)
  assert.equal(direct.frameBytes, thread.frameBytes)
  for (const result of [direct, thread]) {
    assert.ok(result.cpuMs > 0)
    assert.ok(result.mibPerSecond > 0)
    assert.ok(result.peakRssKiB > 0)
  }
})
