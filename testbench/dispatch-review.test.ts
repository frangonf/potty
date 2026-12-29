import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { Action } from '../packages/session/src/index.ts'
import { scenarioRunner } from '../packages/session/src/scenario.ts'
import {
  replayPair,
  visibleCells,
} from '../apps/workspace/src/dispatch-review.ts'

function side(sessionId: string) {
  const runner = scenarioRunner()
  const keys: string[] = []
  return {
    runner,
    keys,
    attachment: {
      sessionId,
      readOnly: false,
      send(input: Action) {
        assert(input.type === 'key')
        keys.push(input.code)
        return true
      },
    },
    frame(sequence: number, job: number) {
      runner.receive({
        sessionId,
        type: 'snapshot',
        sequence,
        snapshot: {
          rows: 14,
          cols: 56,
          cursorRow: 0,
          cursorCol: 0,
          cursorVisible: false,
          isAltScreen: true,
          cells: [],
          visibleLines: [{ row: 0, text: 'Selected ' + job + ' of 3' }],
        },
      })
    },
  }
}

test('the next Dispatch input waits for both independent fresh checkpoints', async () => {
  const a = side('a'),
    b = side('b'),
    control = new AbortController()
  const completed = replayPair([a, b], control.signal)
  for (const [index, job] of [1, 2, 3, 2].entries()) {
    a.frame(index + 1, job)
    if (index) b.frame(index, job)
    await setImmediate()
    assert.equal(a.keys.length, index)
    assert.equal(b.keys.length, index)
    b.frame(index + 1, job)
    await setImmediate()
  }
  assert.deepEqual(a.keys, ['ArrowDown', 'ArrowDown', 'ArrowUp'])
  assert.deepEqual(a.keys, b.keys)
  assert.deepEqual(
    (await completed).map((step) => step.key),
    ['Ready', ...a.keys],
  )
})

test('aborting a paired replay discards unfinished checkpoints and sends no later keys', async () => {
  const a = side('a'),
    b = side('b'),
    control = new AbortController()
  a.frame(1, 1)
  b.frame(1, 1)
  const completed = replayPair([a, b], control.signal)
  await setImmediate()
  a.frame(2, 2)
  control.abort()
  await assert.rejects(completed, { name: 'AbortError' })
  b.frame(2, 2)
  assert.deepEqual(a.keys, ['ArrowDown'])
  assert.deepEqual(a.keys, b.keys)
})

test('the exported grid only contains visible glyphs and does not double-count the tail of a wide character', () => {
  const rows = visibleCells({
    rows: 2,
    cols: 10,
    cursorRow: 0,
    cursorCol: 0,
    cursorVisible: false,
    isAltScreen: true,
    cells: [
      { row: 0, col: 1, width: 2, text: '世' },
      { row: 0, col: 3, width: 1, text: 'X' },
      { row: 0, col: 4, width: 1, text: 'S', invisible: true },
      { row: 1, col: 0, width: 0, text: 'secret' },
    ],
    visibleLines: [{ row: 0, text: 'secret' }],
  })
  assert.deepEqual([...rows[0]!.values()], ['世', '', 'X', ' '])
  assert.equal(rows[1]!.get(0), '')
})
