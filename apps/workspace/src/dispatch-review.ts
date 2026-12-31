import type { Attachment, Snapshot } from '@potty/session'
import {
  changedCells,
  diffScreens,
} from '../../../packages/protocol/src/screen-diff.ts'
import type { scenarioRunner } from '../../../packages/session/src/scenario.ts'

type Side = {
  runner: ReturnType<typeof scenarioRunner>
  attachment: Pick<Attachment, 'sessionId' | 'send' | 'readOnly'>
}
type Checkpoint = { key: string; before: Snapshot; after: Snapshot }
const selected = (job: number) => 'Selected ' + job + ' of 3'

// Each input has a barrier on both sides. A fast guest cannot advance the
// slower guest's marker, and neither can consume interactive input mid-run.
export async function replayPair(sides: Side[], signal: AbortSignal) {
  if (sides.length !== 2) throw Error('Two guests required')
  const history: Checkpoint[] = []
  let ready = selected(1)
  for (const [key, job] of [
    ['Ready', 1],
    ['ArrowDown', 2],
    ['ArrowDown', 3],
    ['ArrowUp', 2],
  ] as const) {
    const marker = selected(job)
    const [before, after] = await Promise.all(
      sides.map(({ runner, attachment }) =>
        runner.run(
          attachment,
          {
            ready,
            steps:
              key === 'Ready'
                ? []
                : [
                    {
                      action: {
                        type: 'key',
                        code: key,
                        action: 'press',
                        mods: 0,
                      },
                      marker,
                    },
                  ],
          },
          { signal },
        ),
      ),
    )
    signal.throwIfAborted()
    if (!before || !after) throw Error('Missing scenario checkpoint')
    history.push({ key, before, after })
    ready = marker
  }
  return history
}

export function describe(diff: ReturnType<typeof diffScreens>) {
  const changes = []
  if (diff.dimensions) changes.push('Grid sizes differ')
  if (diff.cursor) changes.push('Cursor changed')
  if (diff.mode) changes.push('Mode changed')
  if (diff.rows.length)
    changes.push(
      'Changed row' +
        (diff.rows.length === 1 ? '' : 's') +
        ' ' +
        diff.rows.map((r) => r + 1).join(', '),
    )
  return changes.join(' · ') || 'Screens match'
}

function text<K extends keyof HTMLElementTagNameMap>(tag: K, value: string) {
  const el = document.createElement(tag)
  el.textContent = value
  return el
}

// Render only the visible cell payload. Line text may include concealed
// characters. Terminal data never supplies HTML, CSS, URLs or attributes.
export function visibleCells(frame: Snapshot) {
  const rows = Array.from(
    { length: frame.rows },
    () => new Map<number, string>(),
  )
  for (const cell of frame.cells) {
    rows[cell.row]!.set(
      cell.col,
      cell.width === 0
        ? ''
        : cell.invisible
          ? ' '.repeat(cell.width)
          : cell.text,
    )
    if (cell.width === 2) rows[cell.row]!.set(cell.col + 1, '')
  }
  return rows
}

// Show one concrete style difference per checkpoint. Only validated color
// and flag values appear here. Keep concealed cells out of the description.
export function firstStyleChange(
  before: Snapshot,
  after: Snapshot,
  changes = changedCells(before, after),
) {
  if (!changes.size) return
  const index = (frame: Snapshot) =>
    new Map(frame.cells.map((c) => [c.row * frame.cols + c.col, c] as const))
  const left = index(before)
  const right = index(after)
  const width = Math.min(before.cols, after.cols)
  for (const [row, columns] of changes) {
    if (row >= before.rows || row >= after.rows) continue
    for (let col = 0; col < width; col++) {
      if (!columns.has(col)) continue
      const a = left.get(row * before.cols + col)
      const b = right.get(row * after.cols + col)
      if (a?.invisible || b?.invisible || a?.width === 0 || b?.width === 0)
        continue
      const details: string[] = []
      for (const key of ['foreground', 'background'] as const) {
        const from = a?.[key]?.toLowerCase() ?? 'default'
        const to = b?.[key]?.toLowerCase() ?? 'default'
        if (from !== to) details.push(key + ' ' + from + ' → ' + to)
      }
      for (const key of [
        'bold',
        'italic',
        'underline',
        'strikethrough',
        'inverse',
        'faint',
      ] as const) {
        if (!!a?.[key] !== !!b?.[key])
          details.push(key + (a?.[key] ? ' on → off' : ' off → on'))
      }
      if (details.length)
        return (
          'Row ' +
          (row + 1) +
          ', column ' +
          (col + 1) +
          ' · ' +
          details.join(' · ')
        )
    }
  }
}

function screen(
  frame: Snapshot,
  name: string,
  changed: Map<number, Set<number>>,
) {
  const panel = document.createElement('section')
  const cursor = frame.cursorVisible
    ? 'cursor ' + (frame.cursorCol + 1) + ', ' + (frame.cursorRow + 1)
    : 'cursor hidden'
  panel.append(
    text('h2', name),
    text(
      'small',
      [
        frame.cols + ' × ' + frame.rows,
        frame.isAltScreen ? 'alternate' : 'main',
        cursor,
        frame.mouseTracking ? 'mouse on' : 'mouse off',
      ].join(' · '),
    ),
  )
  const pre = document.createElement('pre')
  pre.tabIndex = 0
  pre.setAttribute('aria-label', name + ' checkpoint')
  const rows = visibleCells(frame)
  for (const [row, cells] of rows.entries()) {
    const line = document.createElement('span')
    const columns = changed.get(row)
    line.append(text('i', String(row + 1).padStart(3) + '  '))
    let run = ''
    let highlighted = false
    const flush = () => {
      if (run) line.append(highlighted ? text('mark', run) : run)
      run = ''
    }
    for (let i = 0; i < frame.cols; i++) {
      const changed = columns?.has(i) ?? false
      if (changed !== highlighted) {
        flush()
        highlighted = changed
      }
      run += cells.get(i) ?? ' '
    }
    flush()
    pre.append(line, '\n')
  }
  panel.append(pre)
  return panel
}

export function review(history: Checkpoint[]) {
  const panel = document.createElement('div')
  panel.className = 'dispatch-review'
  const first = text('strong', 'All checkpoints match')
  first.id = 'first-change'
  panel.append(first)
  const trace = document.createElement('div')
  trace.id = 'trace'
  let found = false
  for (const [i, { key, before, after }] of history.entries()) {
    const diff = diffScreens(before, after)
    const cells = changedCells(before, after)
    const step = document.createElement('details')
    step.id = 'step-' + i
    step.dataset.result = diff.equal ? 'match' : 'changed'
    if (!found && !diff.equal) {
      first.textContent = 'First change at step ' + i + ' · ' + key
      step.open = true
      found = true
    }
    const summary = text('summary', i + '   ' + key)
    summary.append(text('b', describe(diff)))
    const pair = document.createElement('div')
    pair.className = 'grid'
    pair.append(
      screen(before, 'Baseline', cells),
      screen(after, 'Candidate', cells),
    )
    // Put the changed text together for narrow layouts and screen readers.
    const marks = pair.querySelectorAll('mark')
    if (
      diff.rows.length === 1 &&
      marks.length === 2 &&
      pair.querySelectorAll('section:has(mark)').length === 2
    ) {
      const [oldText, newText] = Array.from(marks, (m) => m.textContent ?? '')
      if (
        oldText?.trim() &&
        newText?.trim() &&
        oldText !== newText &&
        oldText.length + newText.length <= 72
      )
        summary.append(text('code', oldText + ' → ' + newText))
    }
    step.append(summary)
    const style = firstStyleChange(before, after, cells)
    if (style) step.append(text('small', style))
    step.append(pair)
    trace.append(step)
  }
  panel.append(trace)
  return panel
}

declare const PREVIEW_CSS: string
// A self-contained, script-free reviewer. Never serialize the running
// terminals, page, or arbitrary DOM mutations from browser extensions.
export function saveReview(history: Checkpoint[], hashes: string[]) {
  const doc = document.implementation.createHTMLDocument(
    'Dispatch · Offline comparison',
  )
  doc.documentElement.lang = 'en'
  const charset = doc.createElement('meta')
  charset.setAttribute('charset', 'utf-8')
  const policy = doc.createElement('meta')
  policy.httpEquiv = 'Content-Security-Policy'
  policy.content =
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
  const viewport = doc.createElement('meta')
  viewport.name = 'viewport'
  viewport.content = 'width=device-width, initial-scale=1'
  doc.head.prepend(charset, policy, viewport)
  doc.head.append(text('style', PREVIEW_CSS))
  const main = doc.createElement('main')
  main.append(
    text('header', 'Potty   /   Offline comparison'),
    text('h1', 'Dispatch'),
    text(
      'p',
      'Expand each step to compare visible screens. Highlighted cells changed text, width or style. Row and column numbers start at 1.',
    ),
    review(history),
  )
  for (const [i, digest] of hashes.entries()) {
    const p = text('p', (i === 0 ? 'Baseline' : 'Candidate') + ' SHA-256 ')
    p.append(text('code', digest))
    main.append(p)
  }
  doc.body.append(main)
  const link = document.createElement('a')
  link.download = 'dispatch-review.html'
  const url = URL.createObjectURL(
    new Blob(['<!doctype html>\n', doc.documentElement.outerHTML], {
      type: 'text/html;charset=utf-8',
    }),
  )
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
