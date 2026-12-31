import {
  imageDelta,
  restoreImages,
} from '../../../packages/protocol/src/images.ts'
import type { Event, Snapshot } from '../../../packages/session/src/index.ts'

export type Frame = Extract<Event, { type: 'snapshot' }>
// Every entry in visibleLines replaces the entire row, including its cells.
// A row with no cells erases the previous contents. All grid metadata is fresh.
export type Patch = Omit<Frame, 'type'> & { type: 'rows'; base: number }

function compatible(previous: Frame, next: Frame | Patch) {
  const a = previous.snapshot,
    b = next.snapshot
  return (
    previous.sessionId === next.sessionId &&
    Number.isSafeInteger(next.sequence) &&
    next.sequence > previous.sequence &&
    a.rows === b.rows &&
    a.cols === b.cols &&
    a.isAltScreen === b.isAltScreen
  )
}

function complete(s: Snapshot) {
  return (
    s.visibleLines.length === s.rows &&
    s.visibleLines.every((line, i) => line.row === i)
  )
}

// Only canonical row-major grids can be reconstructed without reordering cells.
function byRow(s: Snapshot) {
  const rows = Array.from({ length: s.rows }, (): Snapshot['cells'] => [])
  let last = -1
  for (const cell of s.cells) {
    if (cell.row < last || !rows[cell.row]) return
    rows[cell.row]!.push(cell)
    last = cell.row
  }
  return rows
}

function equalCells(a: Snapshot['cells'], b: Snapshot['cells']) {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const left = a[i]!,
      right = b[i]!
    // Comparing the text alone misses style-only updates and moved glyphs.
    for (const key of Object.keys(left) as (keyof typeof left)[])
      if (left[key] !== right[key]) return false
    for (const key in right) if (!Object.hasOwn(left, key)) return false
  }
  return true
}

export function encodeFrame(
  previous: Frame | undefined,
  current: Frame,
): Frame | Patch {
  const next = current.snapshot
  if (
    !previous ||
    (next.cells.length < 64 &&
      !(next.graphics && previous.snapshot.graphics)) ||
    !compatible(previous, current) ||
    !complete(previous.snapshot) ||
    !complete(next)
  )
    return current
  const prior = previous.snapshot
  const changed = new Set<number>()
  for (const { row, text } of next.visibleLines)
    if (prior.visibleLines[row]!.text !== text) changed.add(row)
  if (changed.size > next.rows / 2 && !next.graphics) return current
  const before = byRow(prior),
    after = byRow(next)
  if (!before || !after) return current
  for (let i = 0; i < next.rows; i++)
    if (!changed.has(i) && !equalCells(before[i]!, after[i]!)) changed.add(i)
  if (changed.size > next.rows / 2 && !next.graphics) return current
  const cells = next.cells.filter((c) => changed.has(c.row))
  if (cells.length > next.cells.length / 2 && !next.graphics) return current
  return {
    ...current,
    type: 'rows',
    base: previous.sequence,
    snapshot: {
      ...next,
      ...(next.graphics && {
        graphics: imageDelta(next.graphics, prior.graphics),
      }),
      visibleLines: next.visibleLines.filter((line) => changed.has(line.row)),
      cells,
    },
  }
}

export function decodeFrame(previous: Frame, patch: Patch): Frame {
  const prior = previous.snapshot,
    update = patch.snapshot
  if (
    patch.base !== previous.sequence ||
    !compatible(previous, patch) ||
    !complete(prior) ||
    update.visibleLines.length > prior.rows ||
    update.cells.length > prior.cols * prior.rows
  )
    throw Error('Invalid row update')
  const rows = byRow(prior)
  if (!rows) throw Error('Invalid base screen')
  const visibleLines = prior.visibleLines.slice()
  const changed = new Set<number>()
  for (const line of update.visibleLines) {
    if (!Number.isInteger(line.row) || !rows[line.row] || changed.has(line.row))
      throw Error('Invalid replacement row')
    changed.add(line.row)
    visibleLines[line.row] = line
    rows[line.row] = []
  }
  for (const cell of update.cells) {
    if (!changed.has(cell.row)) throw Error('Invalid replacement cell')
    rows[cell.row]!.push(cell)
  }
  const cells = rows.flat()
  if (cells.length > prior.cols * prior.rows) throw Error('Oversized update')
  return {
    type: 'snapshot',
    sessionId: patch.sessionId,
    sequence: patch.sequence,
    snapshot: {
      ...update,
      visibleLines,
      cells,
      ...(update.graphics && {
        graphics: restoreImages(update.graphics, prior.graphics),
      }),
    },
  }
}

// Consumers may keep or mutate frames. Never share our reconstruction state.
export function deliver(frame: Frame): Frame {
  const { snapshot } = frame
  return {
    ...frame,
    snapshot: {
      ...snapshot,
      ...(snapshot.graphics && { graphics: restoreImages(snapshot.graphics) }),
      visibleLines: snapshot.visibleLines.map((line) => ({ ...line })),
      cells: snapshot.cells.map((cell) => ({ ...cell })),
      ...(snapshot.commands && {
        commands: snapshot.commands.map((command) => ({ ...command })),
      }),
    },
  }
}
