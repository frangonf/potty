import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createProbe,
  history,
  writerCaughtUp,
  watchOutput,
} from './checkpoint-session.ts'
import { rendererRss } from './browser-checkpoints.ts'

const bytes = (text: string) => new TextEncoder().encode(text)
const item = (ordinal: number) => ({
  ordinal,
  image: bytes('vm'),
  output: bytes('prefix'),
  files: [],
  digest: 'parked',
})

test('a writer moving past the observed boundary cannot replace a good checkpoint', () => {
  const saved = history()
  for (let i = 1; i <= 3; i++) saved.put(item(i))
  assert.equal(saved.put(item(4), 'earlier'), undefined)
  assert.equal(saved.get(1).ordinal, 1)
  assert.throws(() => saved.get(4), /evicted/)
  assert.equal(saved.put(item(5), 'parked')?.evicted, 1)
  assert.throws(() => saved.get(1), /evicted/)
})

test('a joined writer must have printed its complete sequence exactly once', () => {
  const rows = ['writer 1', 'writer 2', 'writer 3']
  const trace = bytes(rows.join('\n') + '\n')
  assert.ok(writerCaughtUp(trace, ['READY', ...rows, '']))
  for (const lines of [
    [],
    rows.slice(0, -1),
    rows.toReversed(),
    [...rows, ...rows],
    [...rows, 'writer 4'],
  ])
    assert.equal(writerCaughtUp(trace, lines), false)
  assert.equal(writerCaughtUp(trace.slice(1), rows), false)
  const notices = ['notice 1', 'notice 2', 'notice 3']
  assert.ok(writerCaughtUp(trace, [...rows, ...notices], true))
  assert.equal(writerCaughtUp(trace, rows, true), false)
  assert.equal(writerCaughtUp(trace, [...notices, ...rows], true), false)
  assert.equal(
    writerCaughtUp(trace, [...rows, ...notices, ...notices], true),
    false,
  )
})

test('memory samples include the test renderers alone and fail closed on missing measurements', () => {
  const processes = [
    { type: 'browser', id: 1 },
    { type: 'Renderer', id: 2 },
    { type: 'GPU', id: 3 },
    { type: 'renderer', id: 4 },
  ]
  assert.deepEqual(
    rendererRss(processes, (ids) => {
      assert.deepEqual(ids, [2, 4])
      return [12, 13]
    }),
    { rendererCount: 2, rendererRssKiB: 25 },
  )
  for (const values of [[], [12], [12, 0], [1, NaN]]) {
    assert.throws(() => rendererRss(processes, () => values))
  }
  for (const invalid of [
    [],
    [processes[0]!],
    [...processes, processes[1]!],
    [{ type: 'renderer', id: 0 }],
  ]) {
    let calls = 0
    assert.throws(() =>
      rendererRss(invalid, () => {
        calls++
        return []
      }),
    )
    assert.equal(calls, 0)
  }
})

test('queued PTY bytes block a save even if the mount did not change and drain only once', async () => {
  const stream = new TransformStream<Uint8Array, Uint8Array>()
  const writer = stream.writable.getWriter()
  const reader = watchOutput(stream.readable.getReader())
  const waiting = reader.peek()
  assert.equal(reader.pending(), false)
  const late = bytes('notice 1\r\n')
  await writer.write(late)
  await waiting
  assert.equal(reader.pending(), true)
  const saved = history()
  assert.equal(saved.put(item(1), 'parked', reader.pending()), undefined)
  assert.deepEqual((await reader.read()).value, late)
  assert.equal(reader.pending(), false)
  assert.equal(saved.put(item(2), 'parked', reader.pending())?.count, 1)
  await writer.close()
  assert.equal((await reader.read()).done, true)
})

test('the browser probe rejects an incompatible kernel before any guest is created', () => {
  assert.throws(
    () =>
      createProbe(
        bytes('other build'),
        () => assert.fail('Unexpected terminal'),
        {
          observe: async () => assert.fail('Unexpected measurement'),
        },
      ),
    /Unexpected guest image/,
  )
})
