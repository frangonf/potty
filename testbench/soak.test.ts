import assert from 'node:assert/strict'
import { test } from 'node:test'
import { settings, summarize } from './soak.ts'

test('soak durations and cycle counts are bounded before launch', () => {
  assert.deepEqual(settings(['--seconds', '3', '--cycles', '1']), {
    seconds: 3,
    cycles: 1,
  })
  for (const bad of ['0', '-1', '1.5', 'Infinity', '1000000']) {
    assert.throws(() => settings(['--seconds', bad]))
    assert.throws(() => settings(['--cycles', bad]))
  }
  assert.throws(() => settings(['--project', '/']))
  for (const devtools of ['default', 'bounded', 'off']) {
    assert.equal(settings(['--devtools', devtools]).devtools, devtools)
  }
  for (const mode of ['', 'disabled', 'unknown'])
    assert.throws(() => settings(['--devtools', mode]))
})

test('soak summaries retain the first and last latency windows and the tail', () => {
  const values = [...Array(120).fill(10), ...Array(119).fill(40), 200]
  assert.deepEqual(summarize(values), {
    count: 240,
    p50: 10,
    p95: 40,
    max: 200,
    first120p95: 10,
    last120p95: 40,
  })
  assert.equal(summarize([9]).first120p95, 9)
  assert.throws(() => summarize([]))
})
