import wire from './wire.ts'
import type { Cell, Snapshot } from './index.ts'

// Compare the sparse wire grid independently of JSON key order. The engine
// omits plain spaces, but a styled space can still paint the background.
function cellValue(cell: Cell) {
  const flags = [
    cell.bold,
    cell.italic,
    cell.underline,
    cell.strikethrough,
    cell.inverse,
    cell.invisible,
    cell.faint,
  ].map(Boolean)
  if (
    cell.width === 1 &&
    cell.text === ' ' &&
    !cell.foreground &&
    !cell.background &&
    !flags.some(Boolean)
  )
    return undefined
  return JSON.stringify([
    cell.text,
    cell.width,
    cell.foreground?.toLowerCase(),
    cell.background?.toLowerCase(),
    ...flags,
  ])
}

function screenRows(screen: Snapshot) {
  wire.validateSnapshot(screen)
  const rows = Array.from({ length: screen.rows }, () => ({
    text: '',
    cells: new Map<number, string>(),
  }))
  const seen = new Set<number>()
  for (const line of screen.visibleLines) {
    if (seen.has(line.row)) throw Error('Duplicate screen row')
    seen.add(line.row)
    rows[line.row]!.text = line.text
  }
  seen.clear()
  for (const cell of screen.cells) {
    const index = cell.row * screen.cols + cell.col
    if (seen.has(index)) throw Error('Duplicate screen cell')
    seen.add(index)
    const value = cellValue(cell)
    if (value !== undefined) rows[cell.row]!.cells.set(cell.col, value)
  }
  return rows
}

// Use the same normalization as diffScreens, including styled spaces.
// Return coordinates only. Callers decide which visible glyphs to show.
export function changedCells(before: Snapshot, after: Snapshot) {
  const left = screenRows(before),
    right = screenRows(after)
  const result = new Map<number, Set<number>>()
  for (let row = 0; row < Math.max(left.length, right.length); row++) {
    const a = left[row]?.cells,
      b = right[row]?.cells
    const columns = new Set([...(a?.keys() ?? []), ...(b?.keys() ?? [])])
    for (const col of columns)
      if (a?.get(col) === b?.get(col)) columns.delete(col)
    if (columns.size) result.set(row, columns)
  }
  return result
}

export function diffScreens(before: Snapshot, after: Snapshot) {
  const left = screenRows(before),
    right = screenRows(after)
  const rows: number[] = []
  for (let row = 0; row < Math.max(left.length, right.length); row++) {
    const a = left[row],
      b = right[row]
    if (
      !a ||
      !b ||
      a.text !== b.text ||
      a.cells.size !== b.cells.size ||
      [...a.cells].some(([col, value]) => b.cells.get(col) !== value)
    )
      rows.push(row)
  }
  const dimensions = before.cols !== after.cols || before.rows !== after.rows
  const mode =
    before.isAltScreen !== after.isAltScreen ||
    !!before.mouseTracking !== !!after.mouseTracking
  const cursor =
    before.cursorVisible !== after.cursorVisible ||
    (before.cursorVisible &&
      (before.cursorCol !== after.cursorCol ||
        before.cursorRow !== after.cursorRow))
  return {
    equal: !dimensions && !cursor && !mode && !rows.length,
    rows,
    cursor,
    dimensions,
    mode,
  }
}
