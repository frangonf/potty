import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { Action } from '../packages/session/src/index.ts'
import type { Snapshot } from '../packages/protocol/src/index.ts'
import {
  changedCells,
  diffScreens,
} from '../dist/runtime/packages/protocol/screen-diff.mjs'
import { scenarioRunner } from '../packages/session/src/scenario.ts'
import {
  describe,
  firstStyleChange,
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

test('style details name visible differences without exposing concealed cells or line text', () => {
  const before: Snapshot = {
    cols: 8,
    rows: 4,
    cursorRow: 0,
    cursorCol: 0,
    cursorVisible: false,
    isAltScreen: true,
    cells: [
      { row: 0, col: 1, width: 1, text: 'S', invisible: true, bold: true },
      {
        row: 1,
        col: 3,
        width: 1,
        text: 'X',
        foreground: '#AABBCC',
        bold: true,
      },
    ],
    visibleLines: [{ row: 0, text: 'secret' }],
  }
  const after = structuredClone(before)
  after.cells[0]!.bold = false
  after.cells[1]!.foreground = '#aabbcc'
  assert.equal(firstStyleChange(before, after), undefined)
  after.cells[1]!.foreground = '#123456'
  after.cells[1]!.bold = false
  assert.equal(
    firstStyleChange(before, after),
    'Row 2, column 4 · foreground #aabbcc → #123456 · bold on → off',
  )
  after.cells[1]!.invisible = true
  assert.equal(firstStyleChange(before, after), undefined)
  after.cells = [{ row: 2, col: 5, width: 1, text: ' ', background: '#abcdef' }]
  before.cells = []
  assert.equal(
    firstStyleChange(before, after),
    'Row 3, column 6 · background default → #abcdef',
  )
})

test('column highlights follow the same sparse, style-aware grid as row differences', () => {
  const base: Snapshot = {
    cols: 8,
    rows: 4,
    cursorRow: 0,
    cursorCol: 0,
    cursorVisible: false,
    isAltScreen: true,
    cells: [
      {
        row: 0,
        col: 1,
        text: '界',
        width: 2,
        bold: true,
        foreground: '#aabbcc',
      },
      { row: 2, col: 3, text: ' ', width: 1, background: '#123456' },
    ],
    visibleLines: [],
  }
  const edited = structuredClone(base)
  edited.cells[0]!.foreground = '#AABBCC'
  edited.cells.pop()
  edited.cells.push({ row: 1, col: 5, text: ' ', width: 1 })
  assert.deepEqual(changedCells(base, edited), new Map([[2, new Set([3])]]))
  edited.cells[0]!.bold = false
  edited.cells.push({ row: 2, col: 1, text: 'X', width: 1 })
  const expected = new Map([
    [0, new Set([1])],
    [2, new Set([1, 3])],
  ])
  assert.deepEqual(changedCells(base, edited), expected)
  assert.deepEqual(changedCells(edited, base), expected)
  const short = { ...base, rows: 2, cells: base.cells.slice(0, 1) }
  assert.deepEqual(changedCells(base, short), new Map([[2, new Set([3])]]))
  assert.deepEqual(changedCells(short, base), new Map([[2, new Set([3])]]))
  assert.equal(changedCells(base, base).size, 0)
  edited.cells.push(edited.cells[0]!)
  assert.throws(() => changedCells(edited, base), /duplicate/i)
})

const checkpoint: Snapshot = {
  cols: 8,
  rows: 4,
  cursorRow: 1,
  cursorCol: 2,
  cursorVisible: true,
  isAltScreen: true,
  cells: [],
  visibleLines: [],
}

test('cursor, mode and width changes appear without highlighting cells', () => {
  const explicit = { ...checkpoint, visibleLines: [{ row: 1, text: '' }] }
  const same = diffScreens(checkpoint, explicit)
  assert.equal(same.equal, true)
  assert.equal(describe(same), 'Screens match')

  for (const [patch, label] of [
    [{ cursorRow: 2 }, 'Cursor changed'],
    [{ mouseTracking: true }, 'Mode changed'],
    [{ cols: 9 }, 'Grid sizes differ'],
  ] as const) {
    const after = { ...checkpoint, ...patch }
    const diff = diffScreens(checkpoint, after)
    assert.equal(diff.equal, false)
    assert.equal(describe(diff), label)
    assert.equal(changedCells(checkpoint, after).size, 0)
  }
})

test('growing or shrinking the grid lists every missing row but highlights only occupied cells', () => {
  const taller: Snapshot = {
    ...checkpoint,
    rows: 6,
    cells: [{ row: 5, col: 7, width: 1, text: 'X' }],
    visibleLines: [{ row: 5, text: '       X' }],
  }
  for (const [before, after] of [
    [checkpoint, taller],
    [taller, checkpoint],
  ] as const) {
    const diff = diffScreens(before, after)
    assert.equal(diff.equal, false)
    assert.equal(describe(diff), 'Grid sizes differ · Changed rows 5, 6')
    assert.deepEqual(changedCells(before, after), new Map([[5, new Set([7])]]))
  }
})

test('only plain single-column spaces disappear from the sparse grid', () => {
  const before: Snapshot = {
    ...checkpoint,
    cells: [{ row: 0, col: 0, width: 2, text: '界' }],
  }
  const after = structuredClone(before)
  after.cells.push(
    { row: 0, col: 1, width: 0, text: ' ' },
    { row: 1, col: 4, width: 1, text: ' ', underline: true },
    { row: 2, col: 4, width: 1, text: ' ' },
  )
  const diff = diffScreens(before, after)
  assert.equal(diff.equal, false)
  assert.deepEqual(diff.rows, [0, 1])
  const highlights = changedCells(before, after)
  assert.deepEqual(
    highlights,
    new Map([
      [0, new Set([1])],
      [1, new Set([4])],
    ]),
  )
  assert.equal(
    firstStyleChange(before, after, highlights),
    'Row 2, column 5 · underline off → on',
  )
})

test('row and cell comparisons reject a cursor outside either grid', () => {
  const invalid = { ...checkpoint, cursorRow: checkpoint.rows }
  for (const compare of [diffScreens, changedCells]) {
    assert.throws(() => compare(checkpoint, invalid), /invalid snapshot/i)
    assert.throws(() => compare(invalid, checkpoint), /invalid snapshot/i)
  }
})
