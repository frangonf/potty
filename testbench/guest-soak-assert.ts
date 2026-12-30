import type { Snapshot } from '@potty/session'

type Grid = Pick<Snapshot, 'cols' | 'rows'>

// Each synthetic reply clears the grid, writes one ASCII marker at home
// and leaves the cursor just beyond it. Check the decoded cells as well as
// the text used by the page. Never include a screen in an error.
export function marker(
  frame: Snapshot | undefined,
  grid: Grid,
  text: string,
  alternate = false,
) {
  return (
    !!frame &&
    frame.cols === grid.cols &&
    frame.rows === grid.rows &&
    frame.isAltScreen === alternate &&
    frame.cursorVisible &&
    frame.cursorRow === 0 &&
    frame.cursorCol === text.length &&
    frame.visibleLines[0]?.row === 0 &&
    frame.visibleLines[0].text === text &&
    frame.visibleLines
      .slice(1)
      .every(
        (line, i) =>
          line.row > frame.visibleLines[i]!.row &&
          line.row < grid.rows &&
          line.text === '',
      ) &&
    frame.cells.length === text.length &&
    Array.from(text).every((glyph, col) =>
      frame.cells.some(
        (cell) =>
          cell.row === 0 &&
          cell.col === col &&
          cell.width === 1 &&
          !cell.invisible &&
          cell.text === glyph,
      ),
    )
  )
}

export function acknowledgement(
  frame: Snapshot,
  grid: Grid,
  keys: number,
  pressed: boolean,
) {
  const text = frame.visibleLines[0]?.text
  if (!text?.startsWith('ACK-') || !text.endsWith('!')) return false
  if (keys && text === 'ACK-' + keys + '!') return false
  if (!pressed || !marker(frame, grid, 'ACK-' + (keys + 1) + '!'))
    throw Error('Unexpected guest acknowledgement')
  return true
}

// A 3,000-digit burst wraps into full rows and a 40-digit suffix at 80 columns.
export function output(frame: Snapshot, cycle: number) {
  if (frame.isAltScreen || frame.cols !== 80 || frame.rows !== 24) return false
  const suffix = String(cycle).padStart(40, '0')
  const tail = frame.visibleLines.find((line) => line.text === suffix)
  return (
    !!tail &&
    frame.visibleLines.some((line) => line.text === '0'.repeat(80)) &&
    frame.cells.some(
      (cell) =>
        cell.row === tail.row &&
        cell.col === 39 &&
        cell.text === suffix[39] &&
        !cell.invisible &&
        !!cell.foreground,
    )
  )
}

export function memorySample(frame: Snapshot, grid: Grid, ordinal: number) {
  const text = frame.visibleLines[0]?.text
  if (!text?.startsWith('MEM-' + ordinal + '-') || !text.endsWith('!')) return
  const match = /^MEM-\d+-(\d+)-(\d+)!$/.exec(text)
  const totalKiB = Number(match?.[1])
  const availableKiB = Number(match?.[2])
  if (
    !marker(frame, grid, text) ||
    !Number.isSafeInteger(totalKiB) ||
    totalKiB <= 0 ||
    !Number.isSafeInteger(availableKiB) ||
    availableKiB > totalKiB
  )
    throw Error('Invalid guest memory sample')
  return { totalKiB, availableKiB }
}
