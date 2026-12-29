import assert from 'node:assert/strict'
import { test } from 'node:test'
import { aggregateBrowser } from './browser-memory.ts'

test('browser memory accounts for every process but exposes no identifiers', () => {
  const processes = [
    { type: 'browser', id: 4055 },
    { type: 'renderer', id: 6719 },
    { type: 'renderer', id: 6203 },
    { type: 'GPU', id: 5337 },
    { type: 'utility', id: 5902 },
    { type: 'unexpected process details', id: 5114 },
  ]
  const rows = [101, 202, 303, 404, 505, 606].map((rss) => ({
    rss,
    parent: 4316,
  }))
  const sample = aggregateBrowser(processes, rows)
  assert.deepEqual(sample, { main: 101, renderer: 505, gpu: 404, other: 1111 })
  assert.equal(
    Object.values(sample).reduce((a, b) => a + b),
    2121,
  )
  assert.throws(() => aggregateBrowser(processes, rows.slice(1)))
  assert.throws(() => aggregateBrowser([], []))
  for (const rss of [NaN, -2, Infinity, 0, 0.1])
    assert.throws(() =>
      aggregateBrowser(processes, [...rows.slice(1), { rss }]),
    )
})
