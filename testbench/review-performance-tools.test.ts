import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import {
  options,
  summarize,
  traffic,
  delivery,
  phaseBytes,
} from './review-performance-tools.ts'

test('review benchmark defaults to a single bounded synthetic run', () => {
  assert.deepEqual(options([]), {
    runtime: 'node',
    mbps: 50,
    latencyMs: 20,
    concurrent: false,
    prepared: false,
    soakSeconds: 0,
    trials: 1,
  })
  assert.equal(options(['--mbps', '0']).latencyMs, 0)
  assert.equal(
    options(['--runtime', 'vite', '--latency-ms', '120', '--concurrent'])
      .concurrent,
    true,
  )
  assert.equal(options(['--runtime', 'vite', '--prepared']).prepared, true)
  for (const args of [
    ['--runtime', 'custom'],
    ['--trials', '0'],
    ['--trials', '99'],
    ['--soak-seconds', '3601'],
    ['--mbps', '-1'],
    ['--latency-ms', 'NaN'],
    ['--mbps', '1e1'],
    ['--directory', '/'],
  ])
    assert.throws(() => options(args))
})

test('latency reports the median and nearest-rank p95 without mutating trials', () => {
  const values = Array.from({ length: 20 }, (_, i) => 20 - i)
  assert.deepEqual(summarize(values), {
    samples: 20,
    median: 10.5,
    p95: 19,
    max: 20,
  })
  assert.equal(values[0], 20)
  assert.equal(summarize([4.3]).median, 4.3)
  for (const data of [[], [NaN], [Infinity], [-1]])
    assert.throws(() => summarize(data))
})

test('parallel responses share one decimal Mbps rate and idle gaps earn no credit', () => {
  const reserve = delivery(50)
  assert.equal(reserve(20, 62500), 30)
  assert.equal(reserve(20, 62500), 40)
  assert.equal(reserve(70, 62500), 80)
  assert.equal(delivery(0)(1, 62500), 1)
})

test('count compressed stream bytes by phase and keep prior samples immutable', async () => {
  const link = traffic({ mbps: 0, latencyMs: 0 })
  async function send(path: string, bytes: number) {
    await pipeline(
      Readable.from([Buffer.alloc(bytes)]),
      link.shape(path),
      async (stream) => {
        let n = 0
        for await (const part of stream) n += part.length
        assert.equal(n, bytes)
      },
    )
  }
  await send('/reviews/commit.bin', 17)
  const before = link.snapshot()
  await Promise.all([
    send('/potty/unkernel.wasm', 8),
    send('/node-x.erofs', 19),
    send('/node-x.pack', 23),
    send('/potty/ghostty.wasm', 5),
    send('/main.js', 7),
  ])
  assert.equal(before.total, 17)
  assert.deepEqual(phaseBytes(before, link.snapshot()), {
    total: 62,
    artifact: 0,
    kernel: 8,
    range: 19,
    pack: 23,
    other: 12,
  })
})
