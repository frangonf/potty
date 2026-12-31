import { validateFiles } from '../../protocol/src/files.ts'

import type { WorkFile } from './guest.ts'

export function selectedFiles(files: WorkFile[], paths: string[]): WorkFile[] {
  const result = paths.map((path) => {
    const file = files.find((entry) => entry.path === 'server/' + path)
    if (!file) throw Error('Missing selected file')
    return { path, bytes: new Uint8Array(file.bytes) }
  })
  validateFiles(result)
  return result
}

// Index line boundaries, including the LF in each comparison. One MiB of
// newlines must not allocate a million separate strings or edit objects.
function lines(path: string, bytes: Uint8Array) {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes,
    )
    if (text.includes('\0')) throw Error()
  } catch {
    throw Error(
      path + ' contains binary data. Download binary files separately.',
    )
  }
  const offsets = new Uint32Array(text.length + 1)
  let count = 0
  for (let i = 0; i < text.length; i++)
    if (text.charCodeAt(i) === 10) offsets[++count] = i + 1
  if (offsets[count] !== text.length) offsets[++count] = text.length
  return { text, offsets, count }
}
type Lines = ReturnType<typeof lines>
type Edit = { from: number; to: number; addedFrom: number; addedTo: number }

function same(a: Lines, i: number, b: Lines, j: number) {
  let left = a.offsets[i]!,
    right = b.offsets[j]!
  const end = a.offsets[i + 1]!
  if (end - left !== b.offsets[j + 1]! - right) return false
  while (left < end)
    if (a.text.charCodeAt(left++) !== b.text.charCodeAt(right++)) return false
  return true
}

const LIMIT = 192
const CENTER = LIMIT + 1
function insertion(front: Int32Array, distance: number, diagonal: number) {
  return (
    diagonal === -distance ||
    (diagonal !== distance &&
      front[CENTER + diagonal - 1]! < front[CENTER + diagonal + 1]!)
  )
}

// Reconstruct the shortest path from Myers' furthest-reaching diagonals.
// Group adjacent changes so removals always precede their replacements.
function backtrack(trace: Int32Array[], start: number, x: number, y: number) {
  const changes: Edit[] = []
  for (let d = trace.length; d > 0; d--) {
    const front = trace[d - 1]!
    const add = insertion(front, d, x - y)
    const previous = x - y + (add ? 1 : -1)
    x = front[CENTER + previous]!
    y = x - previous
    const from = start + x,
      addedFrom = start + y
    const to = from + Number(!add),
      addedTo = addedFrom + Number(add)
    const next = changes.at(-1)
    if (next && next.from === to && next.addedFrom === addedTo) {
      next.from = from
      next.addedFrom = addedFrom
    } else changes.push({ from, to, addedFrom, addedTo })
  }
  return changes.reverse()
}

function edits(a: Lines, b: Lines): Edit[] {
  let start = 0,
    end = a.count,
    addedEnd = b.count
  while (start < end && start < addedEnd && same(a, start, b, start)) start++
  while (end > start && addedEnd > start && same(a, end - 1, b, addedEnd - 1)) {
    end--
    addedEnd--
  }
  const fallback = [
    { from: start, to: end, addedFrom: start, addedTo: addedEnd },
  ]
  const n = end - start,
    m = addedEnd - start
  if (!n || !m || Math.abs(n - m) > LIMIT) return fallback
  // Bound both the trace and the work spent walking repeated or very
  // long lines. Replacing just the unmatched middle is always exact.
  const front = new Int32Array(2 * LIMIT + 3)
  const trace: Int32Array[] = []
  let budget = 4 * (a.text.length + b.text.length)
  for (let d = 0; d <= LIMIT; d++) {
    for (let k = -d; k <= d; k += 2) {
      const i = CENTER + k
      let x = insertion(front, d, k) ? front[i + 1]! : front[i - 1]! + 1
      let y = x - k
      while (x < n && y < m) {
        const row = start + x
        budget -= a.offsets[row + 1]! - a.offsets[row]!
        if (budget < 0) return fallback
        if (!same(a, row, b, start + y)) break
        x++
        y++
      }
      front[i] = x
      if (x >= n && y >= m) return backtrack(trace, start, n, m)
    }
    trace.push(front.slice())
  }
  return fallback
}

function block(file: Lines, from: number, to: number, prefix: string) {
  if (from === to) return ''
  const end = file.offsets[to]!
  const lf = file.text.charCodeAt(end - 1) === 10
  const stop = end - Number(lf)
  let result = prefix
  // Joining small batches bounds scratch space. A global replace can
  // retain a chain of one string per newline until the patch is flattened.
  for (let pos = file.offsets[from]!; pos < stop; pos += 8192)
    result += file.text
      .slice(pos, Math.min(pos + 8192, stop))
      .split('\n')
      .join('\n' + prefix)
  return result + (lf ? '\n' : '\n\\ No newline at end of file\n')
}

const CONTEXT = 3
function range(start: number, end: number) {
  return (start === end ? start : start + 1) + ',' + (end - start)
}

export function filePatch(
  path: string,
  before: Uint8Array,
  after: Uint8Array,
): string {
  validateFiles([{ path, bytes: before }])
  validateFiles([{ path, bytes: after }])
  if (before.length === after.length && before.every((b, i) => after[i] === b))
    return ''
  const a = lines(path, before),
    b = lines(path, after)
  const changes = edits(a, b)
  let output =
    'diff --git a/' +
    path +
    ' b/' +
    path +
    '\n--- a/' +
    path +
    '\n+++ b/' +
    path +
    '\n'
  for (let i = 0; i < changes.length;) {
    let last = i
    while (
      last + 1 < changes.length &&
      changes[last + 1]!.from - changes[last]!.to <= 2 * CONTEXT
    )
      last++
    let cursor = Math.max(0, changes[i]!.from - CONTEXT)
    const addedStart = Math.max(0, changes[i]!.addedFrom - CONTEXT)
    const end = Math.min(a.count, changes[last]!.to + CONTEXT)
    const addedEnd = Math.min(b.count, changes[last]!.addedTo + CONTEXT)
    output +=
      '@@ -' + range(cursor, end) + ' +' + range(addedStart, addedEnd) + ' @@\n'
    while (i <= last) {
      const edit = changes[i++]!
      output += block(a, cursor, edit.from, ' ')
      output += block(a, edit.from, edit.to, '-')
      output += block(b, edit.addedFrom, edit.addedTo, '+')
      cursor = edit.to
    }
    output += block(a, cursor, end, ' ')
  }
  return output
}
