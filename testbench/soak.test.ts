import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import {
  keyReader,
  lastReply,
  phaseOutput,
  settings,
  summarize,
} from './soak.ts'

test('a queued valid key cannot hide a bad byte in the same snapshot', () => {
  function read(input: string) {
    const result = spawnSync(
      '/bin/bash',
      ['--noprofile', '--norc', '-c', keyReader],
      {
        input,
        encoding: 'utf8',
        env: { HOME: '/dev/null', PATH: '/usr/bin:/bin', LANG: 'C' },
        timeout: 2000,
      },
    )
    assert.ifError(result.error)
    return {
      status: result.status,
      replies: result.stdout.match(/^ACK-\d+!$/gm),
    }
  }
  assert.deepEqual(read('xx'), { status: 0, replies: ['ACK-1!', 'ACK-2!'] })
  for (const bad of ['y', '\n', '\0'])
    assert.deepEqual(read(bad + 'xx'), { status: 1, replies: ['ACK-0!'] })
  assert.deepEqual(read('xyxx'), { status: 1, replies: ['ACK-1!', 'ACK-0!'] })
})

test('only the final screen acknowledgement can confirm a key', () => {
  const prior = 'ACK-9!\n\nACK-10!\n'
  assert.equal(lastReply.exec(prior)?.[1], '10')
  assert.equal(lastReply.exec(prior + '\nACK-11!\n  ')?.[1], '11')
  for (const extra of [
    'unexpected output',
    'XACK-11!',
    'ACK-11',
    'ACK-11! other',
  ])
    assert.equal(lastReply.exec(prior + extra), null)
})

test('every phase counts its own output-session frames and only load tracks gaps', () => {
  let now = 0
  for (const kind of ['warmup', 'control', 'recovery']) {
    const idle = phaseOutput(kind, () => now)
    idle.frame()
    now += 15000
    assert.deepEqual(idle.finish(), { outputSnapshots: 1 })
  }
  const load = phaseOutput('output', () => now)
  now += 10
  load.frame()
  now += 25
  load.frame()
  assert.deepEqual(load.finish(), { outputSnapshots: 2, maxOutputGapMs: 25 })
  assert.deepEqual(phaseOutput('recovery').finish(), { outputSnapshots: 0 })
  assert.throws(() => phaseOutput('output').finish())
})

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
