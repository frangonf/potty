import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fc from 'fast-check'
import {
  decodeFrame,
  deliver,
  encodeFrame,
} from '../dist/runtime/apps/web/frames.mjs'
import type { Frame, Patch } from '../apps/web/src/frames.ts'
import { generation } from './generation.ts'

function screen(rows = 8, cols = 8): Frame {
  return {
    type: 'snapshot',
    sessionId: 'one',
    sequence: 1,
    snapshot: {
      rows,
      cols,
      cursorVisible: true,
      cursorRow: 0,
      cursorCol: 0,
      isAltScreen: false,
      visibleLines: Array.from({ length: rows }, (_, row) => ({
        row,
        text: 'a'.repeat(cols),
      })),
      cells: Array.from({ length: rows * cols }, (_, i) => ({
        row: Math.floor(i / cols),
        col: i % cols,
        text: 'a',
        width: 1,
        foreground: '#000000',
      })),
      commands: [
        {
          ordinal: 1,
          startedAt: 10,
          endedAt: null,
          outcome: 'running',
          exitCode: null,
        },
      ],
    },
  }
}

test('consumer edits leave every nested part of the retained screen intact', () => {
  const retained = screen()
  const original = structuredClone(retained)
  const copy: Frame = deliver(retained)
  assert.deepEqual(copy, original)
  copy.snapshot.cells[0]!.text = 'edit'
  copy.snapshot.visibleLines[0]!.text = 'edit'
  copy.snapshot.commands![0]!.ordinal++
  assert.deepEqual(retained, original)
  copy.snapshot.commands!.pop()
  assert.deepEqual(retained, original)
  delete retained.snapshot.commands
  assert.deepEqual(deliver(retained), retained)
})

const edit = fc.record({
  row: fc.nat(15),
  col: fc.nat(15),
  change: fc.constantFrom(
    'erase',
    'wide',
    'color',
    'text',
    'remove',
    'cursor',
    'new style',
  ),
})

test('row deltas and full fallbacks reconstruct the next frame without editing their base', () =>
  fc.assert(
    fc.property(
      fc.integer({ min: 8, max: 16 }),
      fc.integer({ min: 8, max: 16 }),
      fc.integer({ min: 1, max: 100 }),
      fc.array(edit, { maxLength: 15 }),
      (rows, cols, gap, edits) => {
        const base = screen(rows, cols)
        const before = structuredClone(base)
        const next = structuredClone(base)
        next.sequence += gap
        const s = next.snapshot
        for (const e of edits) {
          const row = e.row % rows,
            col = e.col % cols
          const line = s.visibleLines[row]!
          const cell = s.cells.find((c) => c.row === row && c.col === col)
          switch (e.change) {
            case 'erase':
            case 'wide':
              s.cells = s.cells.filter((c) => c.row !== row)
              line.text = e.change === 'wide' ? '界' : ''
              if (line.text) s.cells.push({ row, col: 0, text: '界', width: 2 })
              break
            case 'text':
              line.text = 'changed'
              break
            case 'color':
              if (cell) cell.foreground = '#ff00aa'
              break
            case 'new style':
              if (cell) cell.bold = true
              break
            case 'remove':
              s.cells = s.cells.filter((c) => c !== cell)
              break
            case 'cursor':
              s.cursorRow = row
              s.cursorCol = col
              break
          }
        }
        s.cells.sort((a, b) => a.row - b.row || a.col - b.col)
        const encoded: Frame | Patch = JSON.parse(
          JSON.stringify(encodeFrame(base, next)),
        )
        if (encoded.type === 'rows') {
          assert.equal(encoded.base, base.sequence)
          assert.throws(() =>
            decodeFrame({ ...base, sequence: base.sequence + 1 }, encoded),
          )
        }
        const result =
          encoded.type === 'rows' ? decodeFrame(base, encoded) : encoded
        assert.deepEqual(result, next)
        assert.deepEqual(base, before)
      },
    ),
    generation(0x6672616d),
  ))

test('patches need ordered rows and cells, 64 cells and at most half the grid replaced', () => {
  const base = screen()
  const change = (edit: (s: Frame['snapshot']) => void) => {
    const next = structuredClone(base)
    next.sequence++
    edit(next.snapshot)
    return encodeFrame(base, next).type
  }
  assert.equal(
    change((s) => {
      s.cells.pop()
    }),
    'snapshot',
  )
  assert.equal(
    change((s) => {
      s.visibleLines[0]!.row = 1
    }),
    'snapshot',
  )
  assert.equal(
    change((s) => {
      s.cells[0]!.row = 1
    }),
    'snapshot',
  )
  for (const n of [4, 5]) {
    const kind = n === 4 ? 'rows' : 'snapshot'
    assert.equal(
      change((s) => {
        for (const line of s.visibleLines.slice(0, n)) line.text = 'edited'
      }),
      kind,
    )
    assert.equal(
      change((s) => {
        for (const cell of s.cells) if (cell.row < n) cell.italic = true
      }),
      kind,
    )
  }
  // Five short rows can exceed the row budget with just five cells.
  const short = screen(8, 24)
  short.snapshot.cells = short.snapshot.cells.filter(
    (c) => c.row >= 5 || c.col === 0,
  )
  const recolored = structuredClone(short)
  recolored.sequence++
  for (const cell of recolored.snapshot.cells)
    if (cell.row < 5) cell.bold = true
  assert.equal(encodeFrame(short, recolored).type, 'snapshot')

  // With uneven rows the cell budget can bind before the row budget.
  for (const count of [32, 33]) {
    const large = screen(8, 16)
    // Keep 64 cells split across the top and bottom of the grid.
    const all = large.snapshot.cells
    large.snapshot.cells = [...all.slice(0, count), ...all.slice(count - 64)]
    const next = structuredClone(large)
    next.sequence++
    for (const c of next.snapshot.cells) if (c.row < 3) c.bold = true
    assert.equal(
      encodeFrame(large, next).type,
      count === 32 ? 'rows' : 'snapshot',
    )
  }
})

test('an incompatible base forces a full screen and rejects a row update', () => {
  const base = screen()
  const next = { ...screen(), sequence: 2 }
  const patch: Patch = encodeFrame(base, next)
  assert.equal(patch.type, 'rows')
  for (const fields of [
    { sessionId: 'other' },
    { sequence: 1 },
    { sequence: 1.5 },
    { sequence: Number.MAX_SAFE_INTEGER + 1 },
    { snapshot: { ...next.snapshot, cols: 9 } },
    { snapshot: { ...next.snapshot, isAltScreen: true } },
  ]) {
    assert.equal(encodeFrame(base, { ...next, ...fields }).type, 'snapshot')
    assert.throws(
      () => decodeFrame(base, { ...patch, ...fields }),
      /Invalid row update/,
    )
  }
  assert.throws(
    () => decodeFrame(base, { ...patch, base: 0 }),
    /Invalid row update/,
  )
  base.snapshot.visibleLines.pop()
  assert.equal(encodeFrame(base, next).type, 'snapshot')
  assert.throws(() => decodeFrame(base, patch), /Invalid row update/)
})

test('invalid replacement rows and oversized updates cannot change the prior screen', () => {
  const base = screen()
  const before = structuredClone(base)
  const { visibleLines, cells } = base.snapshot
  const patch: Patch = { ...base, type: 'rows', sequence: 2, base: 1 }
  const update = (fields: Partial<Frame['snapshot']>) =>
    decodeFrame(base, {
      ...patch,
      snapshot: { ...patch.snapshot, ...fields },
    })
  assert.deepEqual(update({}), { ...base, sequence: 2 })
  assert.throws(() => update({ rows: 9 }), /Invalid row update/)
  assert.throws(
    () => update({ visibleLines: [...visibleLines, visibleLines[0]!] }),
    /Invalid row update/,
  )
  assert.throws(
    () => update({ cells: [...cells, cells[0]!] }),
    /Invalid row update/,
  )
  for (const row of [0, 0.5, -1, 8]) {
    assert.throws(
      () => update({ visibleLines: [visibleLines[0]!, { row, text: '' }] }),
      /Invalid replacement row/,
    )
  }
  assert.throws(() => update({ visibleLines: [] }), /Invalid replacement cell/)
  assert.throws(
    () =>
      update({
        visibleLines: visibleLines.slice(0, 1),
        cells: Array(9).fill(cells[0]),
      }),
    /Oversized update/,
  )
  assert.deepEqual(base, before)
  const invalid = structuredClone(base)
  invalid.snapshot.cells.reverse()
  assert.throws(() => decodeFrame(invalid, patch), /Invalid base screen/)
})
