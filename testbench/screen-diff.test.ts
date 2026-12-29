import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Snapshot } from '../packages/protocol/src/index.ts'
import {
  diffScreens,
  changedCells,
} from '../dist/runtime/packages/protocol/screen-diff.mjs'

const base: Snapshot = {
  cols: 8,
  rows: 4,
  cursorRow: 0,
  cursorCol: 0,
  cursorVisible: false,
  isAltScreen: true,
  cells: [
    { row: 0, col: 1, text: '界', width: 2, bold: true, foreground: '#aabbcc' },
    { row: 2, col: 3, text: ' ', width: 1, background: '#123456' },
  ],
  visibleLines: [
    { row: 0, text: ' 界' },
    { row: 1, text: '' },
  ],
}

test('compare visible data by position, ignoring command history, spelling of defaults and hidden cursor position', () => {
  const next = structuredClone(base)
  next.commands = [
    {
      ordinal: 1,
      outcome: 'running',
      startedAt: 10,
      endedAt: null,
      exitCode: null,
    },
  ]
  next.cursorCol = 3
  next.mouseTracking = false
  next.cells[0]!.foreground = '#AABBCC'
  next.cells[0]!.italic = false
  next.cells.reverse()
  next.visibleLines.reverse()
  next.cells.push({ row: 3, col: 0, text: ' ', width: 1 })
  assert.deepEqual(diffScreens(base, next), {
    equal: true,
    rows: [],
    cursor: false,
    dimensions: false,
    mode: false,
  })
})

test('detect width, style, text and cell changes independently of ordering', () => {
  for (const patch of [
    { col: 2 },
    { text: '語' },
    { width: 1 },
    { foreground: '#aaccee' },
    { bold: false },
    { inverse: true },
    { faint: true },
    { italic: true },
    { underline: true },
    { strikethrough: true },
    { invisible: true },
  ]) {
    const next = structuredClone(base)
    Object.assign(next.cells[0]!, patch)
    next.cells.pop()
    next.visibleLines[1]!.text = 'edited'
    const result = diffScreens(base, next)
    assert.equal(result.equal, false)
    assert.deepEqual(result.rows, [0, 1, 2])
  }
})

test('detect viewport, visible cursor and terminal mode changes on otherwise identical rows', () => {
  assert.deepEqual(
    diffScreens(base, {
      ...base,
      cols: 10,
      cursorVisible: true,
      mouseTracking: true,
    }),
    { equal: false, rows: [], dimensions: true, cursor: true, mode: true },
  )
  const active = { ...base, cursorVisible: true }
  assert.equal(diffScreens(active, { ...active, cursorCol: 2 }).cursor, true)
  assert.equal(diffScreens(base, { ...base, isAltScreen: false }).mode, true)
  assert.throws(() => diffScreens(base, { ...base, rows: 0 }))
})

test('column highlights follow the same sparse, style-aware grid as row differences', () => {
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
  edited.cells.push(edited.cells[0]!)
  assert.throws(() => changedCells(edited, base), /duplicate/i)
})

test('ambiguous duplicate positions cannot hide a difference', () => {
  const changed = structuredClone(base)
  changed.cells.push({ ...changed.cells[0]!, text: 'x' })
  assert.throws(() => diffScreens(changed, base), /duplicate/i)
  assert.throws(
    () =>
      diffScreens(base, {
        ...base,
        visibleLines: [...base.visibleLines, { row: 0, text: 'y' }],
      }),
    /duplicate/i,
  )
})
