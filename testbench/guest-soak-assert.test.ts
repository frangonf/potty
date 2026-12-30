import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Snapshot } from '@potty/session'
import {
  acknowledgement,
  marker,
  memorySample,
  output,
} from './guest-soak-assert.ts'

const grid = { cols: 80, rows: 24 }

function frame(text: string): Snapshot {
  return {
    ...grid,
    isAltScreen: false,
    cursorVisible: true,
    cursorCol: text.length,
    cursorRow: 0,
    visibleLines: Array.from({ length: grid.rows }, (_, row) => ({
      row,
      text: row === 0 ? text : '',
    })),
    cells: Array.from(text, (text, col) => ({
      row: 0,
      col,
      width: 1 as const,
      text,
    })),
  }
}

test('a guest acknowledgement needs one outstanding press and the exact next counter', () => {
  const next = frame('ACK-12!')
  assert.equal(acknowledgement(next, grid, 11, true), true)
  // A key release or resize can repaint a previously acknowledged screen.
  assert.equal(acknowledgement(frame('ACK-11!'), grid, 11, true), false)
  assert.equal(acknowledgement(frame('ACK-12'), grid, 11, true), false)
  assert.throws(() => acknowledgement(next, grid, 11, false))
  for (const bad of ['ACK-0!', 'ACK-10!', 'ACK-13!', 'ACK-012!']) {
    assert.throws(() => acknowledgement(frame(bad), grid, 11, true))
  }
  next.visibleLines[1]!.text = 'ACK-12!'
  assert.throws(() => acknowledgement(next, grid, 11, true))
})

test('a synthetic marker must match cells, cursor, buffer, dimensions and the whole screen', () => {
  const screen = frame('PRIMARY')
  assert(marker(screen, grid, 'PRIMARY'))
  const sparse = { ...screen, visibleLines: screen.visibleLines.slice(0, 1) }
  assert(marker(sparse, grid, 'PRIMARY'))
  assert(!marker({ ...sparse, visibleLines: [] }, grid, 'PRIMARY'))
  assert(
    !marker(
      { ...sparse, visibleLines: [{ row: 1, text: 'PRIMARY' }] },
      grid,
      'PRIMARY',
    ),
  )
  assert(!marker(screen, grid, 'PRIMARY', true))
  for (const changed of [
    { cols: 79 },
    { rows: 22 },
    { cursorRow: 1 },
    { cursorCol: 6 },
    { cursorVisible: false },
    { cells: screen.cells.slice(1) },
  ]) {
    assert(!marker({ ...screen, ...changed }, grid, 'PRIMARY'))
  }
  screen.cells[0]!.invisible = true
  assert(!marker(screen, grid, 'PRIMARY'))
})

test('output requires colored wrapped digits ending in the active cycle number', () => {
  const screen = frame('10'.padStart(40, '0'))
  assert(!output(screen, 10))
  for (const cell of screen.cells) cell.foreground = '#00ff00'
  assert(!output(screen, 10))
  screen.visibleLines[1]!.text = '0'.repeat(grid.cols)
  for (let col = 0; col < grid.cols; col++)
    screen.cells.push({
      row: 1,
      col,
      width: 1,
      text: '0',
      foreground: '#00ff00',
    })
  assert(output(screen, 10))
  delete screen.cells[39]!.foreground
  assert(!output(screen, 10))
  screen.cells[39]!.foreground = '#00ff00'
  assert(!output(screen, 1))
  screen.isAltScreen = true
  assert(!output(screen, 10))
})

test('only a fresh, complete guest memory sample in range is accepted', () => {
  const sample = frame('MEM-2-365000-312345!')
  assert.deepEqual(memorySample(sample, grid, 2), {
    totalKiB: 365000,
    availableKiB: 312345,
  })
  assert.equal(memorySample(sample, grid, 3), undefined)
  assert.equal(memorySample(frame('MEM-3-1-'), grid, 3), undefined)
  for (const bad of ['0-0', '8-9', '99999999999999999-0', '1--1']) {
    assert.throws(() => memorySample(frame('MEM-3-' + bad + '!'), grid, 3))
  }
})
