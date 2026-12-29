import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fc from 'fast-check'
import { firstMismatch } from '../dist/runtime/packages/protocol/comparison.mjs'
import { diffScreens } from '../dist/runtime/packages/protocol/screen-diff.mjs'
import type { Cell, Snapshot } from '../packages/protocol/src/index.ts'
import { generation } from './generation.ts'

test('the first differing byte row agrees with splitting complete lines, even for non-UTF8 data', () =>
  fc.assert(
    fc.property(
      fc.uint8Array(),
      fc.uint8Array(),
      fc.uint8Array(),
      (prefix, left, right) => {
        const expected = Buffer.concat([prefix, left]),
          actual = Buffer.concat([prefix, right])
        function lines(data: Buffer) {
          return data.toString('latin1').match(/[^\n]*\n|[^\n]+$/g) ?? []
        }
        const a = lines(expected),
          b = lines(actual)
        let i = 0
        while (i < a.length && a[i] === b[i]) i++
        const mismatch =
          i < a.length || i < b.length
            ? { line: i + 1, expected: a[i] ?? null, actual: b[i] ?? null }
            : undefined
        assert.deepEqual(firstMismatch(expected, actual), mismatch)
      },
    ),
    {
      ...generation(0x6c696e65),
      examples: [
        [Uint8Array.of(10, 255, 10), Uint8Array.of(10), new Uint8Array()],
      ],
    },
  ))

test('screen comparison is symmetric and reports only the edited rows regardless of sparse ordering', () =>
  fc.assert(
    fc.property(
      fc.uniqueArray(fc.integer({ min: 0, max: 15 })),
      fc.boolean(),
      (rows, reverse) => {
        const base: Snapshot = {
          rows: 16,
          cols: 8,
          cursorRow: 0,
          cursorCol: 0,
          cursorVisible: false,
          isAltScreen: false,
          visibleLines: Array.from({ length: 16 }, (_, row) => ({
            row,
            text: 'A',
          })),
          cells: Array.from({ length: 16 }, (_, row) => ({
            row,
            col: 0,
            width: 1,
            text: 'A',
            foreground: '#ffaa00',
          })),
        }
        const after = structuredClone(base)
        for (const cell of after.cells) {
          cell.foreground = '#FFAA00'
          if (rows.includes(cell.row)) cell.italic = true
        }
        after.cells.push({ row: 0, col: 1, text: ' ', width: 1 })
        if (reverse) {
          after.cells.reverse()
          after.visibleLines.reverse()
        }
        const difference = diffScreens(base, after)
        assert.deepEqual(difference, diffScreens(after, base))
        assert.equal(difference.equal, rows.length === 0)
        assert.deepEqual(
          difference.rows,
          rows.slice().sort((a, b) => a - b),
        )
      },
    ),
    generation(0x64696666),
  ))

const blank: Snapshot = {
  rows: 16,
  cols: 8,
  cursorRow: 0,
  cursorCol: 0,
  cursorVisible: true,
  isAltScreen: false,
  visibleLines: [],
  cells: [],
}

test('sparse rows preserve styled blanks, wide cells and ordinary glyphs', () =>
  fc.assert(
    fc.property(
      fc.uniqueArray(
        fc.record({
          row: fc.integer({ min: 0, max: blank.rows - 1 }),
          col: fc.integer({ min: 0, max: blank.cols - 2 }),
          mark: fc.constantFrom<Partial<Cell> | null>(
            null,
            { text: 'a' },
            { width: 0 },
            { width: 2 },
            { text: '界', width: 2 },
            { foreground: '#aAbBcC' },
            { background: '#bbAAff' },
            { bold: true },
            { italic: true },
            { underline: true },
            { inverse: true },
            { invisible: true },
            { strikethrough: true },
            { faint: true },
          ),
        }),
        { selector: ({ row }) => row },
      ),
      (edits) => {
        const grid: Snapshot = {
          ...blank,
          visibleLines: edits.map(({ row }) => ({ row, text: '' })),
          cells: edits.map(({ row, col, mark }) => ({
            row,
            col,
            text: ' ',
            width: 1,
            ...mark,
          })),
        }
        const rows = edits
          .filter(({ mark }) => mark !== null)
          .map(({ row }) => row)
          .sort((a, b) => a - b)
        const expected = {
          equal: rows.length === 0,
          rows,
          cursor: false,
          mode: false,
          dimensions: false,
        }
        assert.deepEqual(diffScreens(blank, grid), expected)
        assert.deepEqual(diffScreens(grid, blank), expected)
      },
    ),
    generation(0x67726964),
  ))

test('resizing and terminal controls affect equality even on an empty screen', () =>
  fc.assert(
    fc.property(
      fc.record({
        rows: fc.constantFrom(2, 15, 16, 16, 17, 100),
        cols: fc.constantFrom(2, 8, 8, 240),
        cursorVisible: fc.boolean(),
        cursorRow: fc.integer({ min: 0, max: 1 }),
        cursorCol: fc.integer({ min: 0, max: 1 }),
        isAltScreen: fc.boolean(),
        mouseTracking: fc.boolean(),
      }),
      (state) => {
        const grid = { ...blank, ...state }
        const shorter = Math.min(grid.rows, blank.rows)
        const rows = Array.from(
          { length: Math.abs(grid.rows - blank.rows) },
          (_, i) => shorter + i,
        )
        const cursor =
          !state.cursorVisible || state.cursorRow + state.cursorCol > 0
        const dimensions = rows.length > 0 || state.cols !== blank.cols
        const mode = state.isAltScreen || state.mouseTracking
        const expected = {
          equal: !(cursor || mode || dimensions),
          rows,
          cursor,
          mode,
          dimensions,
        }
        assert.deepEqual(diffScreens(blank, grid), expected)
        assert.deepEqual(diffScreens(grid, blank), expected)
      },
    ),
    generation(0x73697a65),
  ))

test('comparison validates both inputs before normalizing sparse cells', () => {
  for (const invalid of [
    { ...blank, cursorRow: blank.rows },
    {
      ...blank,
      cells: [
        { row: 0, col: 0, text: ' ', width: 1 as const, background: 'red' },
      ],
    },
  ]) {
    assert.throws(() => diffScreens(blank, invalid), /invalid snapshot/i)
    assert.throws(() => diffScreens(invalid, blank), /invalid snapshot/i)
  }
})
