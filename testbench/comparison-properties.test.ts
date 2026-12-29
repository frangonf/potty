import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fc from 'fast-check'
import { firstMismatch } from '../dist/runtime/packages/protocol/comparison.mjs'
import { diffScreens } from '../dist/runtime/packages/protocol/screen-diff.mjs'
import type { Snapshot } from '../packages/protocol/src/index.ts'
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
