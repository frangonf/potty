import assert from 'node:assert/strict'
import { test } from 'node:test'
import runtime from '../dist/runtime/packages/protocol/wire.cjs'
import type { Cell, Snapshot } from '../packages/protocol/src/index.ts'

const wire: typeof import('../packages/protocol/src/wire.ts').default = runtime
const line = { row: 0, text: 'aa' }
const cell: Cell = { row: 0, col: 0, text: 'a', width: 1 }
const frame: Snapshot = {
  cols: 2,
  rows: 2,
  cursorRow: 0,
  cursorCol: 0,
  cursorVisible: true,
  isAltScreen: false,
  mouseTracking: false,
  visibleLines: [line, { ...line, row: 1 }],
  cells: [
    cell,
    { ...cell, col: 1 },
    { ...cell, row: 1 },
    { ...cell, row: 1, col: 1 },
  ],
}

test('a full snapshot fits exactly and every visible line is checked', () => {
  wire.validateSnapshot(frame)
  for (const change of [
    { mouseTracking: 1 },
    { isAltScreen: null },
    { visibleLines: [line, { ...line, row: 2 }] },
    { visibleLines: [...frame.visibleLines, line] },
    { cells: [...frame.cells, cell] },
  ])
    assert.throws(() => wire.validateSnapshot({ ...frame, ...change }), {
      name: 'Error',
    })
})

function withCellField(field: string, value: unknown) {
  return { ...frame, cells: [{ ...cell, [field]: value }] }
}

test('each optional cell style requires a boolean', () => {
  for (const flag of [
    'bold',
    'italic',
    'underline',
    'faint',
    'inverse',
    'invisible',
    'strikethrough',
  ]) {
    wire.validateSnapshot(withCellField(flag, true))
    wire.validateSnapshot(withCellField(flag, false))
    assert.throws(
      () => wire.validateSnapshot(withCellField(flag, 'yes')),
      { name: 'Error' },
      flag,
    )
  }
})

test('foreground and background require a complete six-digit hex color', () => {
  for (const field of ['foreground', 'background']) {
    wire.validateSnapshot(withCellField(field, '#00aaFF'))
    for (const value of ['#fff', '!#00aaFF', '#00aaFF!', ['#00aaFF']])
      assert.throws(
        () => wire.validateSnapshot(withCellField(field, value)),
        { name: 'Error' },
        field,
      )
  }
})
