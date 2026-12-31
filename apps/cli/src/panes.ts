import { stdin, stdout } from 'node:process'
import { parseArgs } from 'node:util'
import {
  openPanes,
  type PaneLayout,
  type PaneWorkspace,
} from '../../../packages/sidecar/src/pane-workspace.ts'
import type { Snapshot } from '../../../packages/protocol/src/index.ts'
import { keyboard, paint, safe } from './tty.ts'

const help = `potty panes --terminal-browser /absolute/path/to/terminal-browser
    [--project DIR] [--kitty] [--allow-input] [-- /absolute/agent ARG...]

Start a fresh local text workspace with two private PTYs at most.
--kitty displays images on an outer terminal with Kitty graphics support.
Trust the browser executable, project and processes under your account.
The dedicated socket can open the approved browser, list and focus these panes.
--allow-input also grants text paste and Ctrl+V to the chosen agent.
Without an agent the primary pane runs clean Bash. No scripting of existing shells.
Ctrl+\\ switches panes. Ctrl+] ends this workspace, including both processes.`

function boxes(layout: PaneLayout, cols: number, rows: number) {
  const first = layout.panes[0]!,
    second = layout.panes[1]
  const { direction, size } = layout
  const side = direction === 'left' || direction === 'right'
  const before = direction === 'left' || direction === 'up'
  const span = (side ? cols : rows) - 1
  if (!second || span < 4) {
    const pane = layout.panes.find((p) => p.id === layout.focused) ?? first
    return [{ pane, col: 0, row: 0, cols, rows }]
  }
  const split = Math.min(span - 2, Math.max(2, Math.round(size * span)))
  return [first, second].map((pane, i) => {
    const length = i ? split : span - split
    const start = (before ? i : 1 - i) ? 0 : span - length + 1
    return side
      ? { pane, col: start, row: 0, cols: length, rows }
      : { pane, col: 0, row: start, cols, rows: length }
  })
}

async function interactive(
  options: Parameters<typeof openPanes>[0],
  kitty = false,
) {
  if (!stdin.isTTY || !stdout.isTTY)
    throw Error('An interactive terminal is required')
  const graphics = kitty ? await import('./pane-images.ts') : undefined
  const images = graphics && new graphics.PaneImages()
  let view: PaneLayout | undefined
  let workspace: PaneWorkspace | undefined
  let blocked = false,
    pending = false,
    stopped = false,
    focused = ''
  let feed: ReturnType<typeof keyboard> | undefined
  const grids = new Map<string, string>()
  function draw() {
    if (!view || !workspace || stopped) return
    if (blocked) {
      pending = true
      return
    }
    pending = false
    const cols = Math.max(2, Math.min(240, stdout.columns))
    const rows = Math.max(2, Math.min(99, stdout.rows - 1))
    const frame: Snapshot = {
      cols,
      rows: rows + 1,
      cursorCol: 0,
      cursorRow: 0,
      cursorVisible: false,
      isAltScreen: true,
      cells: [],
      visibleLines: [],
    }
    const active = view.panes.find((p) => p.id === view!.focused)!
    for (const id of grids.keys())
      if (!view.panes.some((p) => p.id === id)) grids.delete(id)
    const layout = boxes(view, cols, rows)
    for (const box of layout) {
      const { id, snapshot } = box.pane
      const geometry = box.cols + 'x' + box.rows
      if (
        grids.get(id) !== geometry &&
        workspace.send(id, {
          type: 'resize',
          cols: box.cols,
          rows: box.rows,
          ...graphics?.cellPixels,
        })
      )
        grids.set(id, geometry)
      if (!snapshot) continue
      for (const cell of snapshot.cells) {
        if (
          cell.row >= box.rows ||
          cell.col + cell.width > box.cols ||
          !cell.width
        )
          continue
        frame.cells.push({
          ...cell,
          col: cell.col + box.col,
          row: cell.row + box.row,
        })
      }
      if (
        id === active.id &&
        snapshot.cursorCol < box.cols &&
        snapshot.cursorRow < box.rows
      ) {
        frame.cursorVisible = snapshot.cursorVisible
        frame.cursorCol = box.col + snapshot.cursorCol
        frame.cursorRow = box.row + snapshot.cursorRow
      }
    }
    const prepared = images?.prepare(frame, layout)
    const warning = prepared?.limited
      ? ' | Images hidden (limit)'
      : !images && layout.some(({ pane }) => pane.snapshot?.graphics)
        ? ' | Images hidden | use --kitty'
        : ''
    const label =
      'Active: ' +
      active.name +
      warning +
      ' | Ctrl+\\ switch | Ctrl+] end | ' +
      (options.allowInput ? 'Agent paste enabled' : 'Agent paste disabled')
    const line = safe(view.notice || label).slice(0, cols - 1)
    for (const [col, text] of Array.from(line).entries())
      frame.cells.push({ col, row: rows, text, width: 1, inverse: true })
    if (!stdout.write(prepared ? prepared.paint() : paint(frame))) {
      blocked = true
      stdout.once('drain', drain)
    }
  }
  function drain() {
    blocked = false
    if (pending) draw()
  }
  const end = () => {
    void workspace?.close()
  }
  function update(layout: PaneLayout) {
    view = layout
    const id = view.focused
    if (id !== focused) {
      if (focused) workspace?.send(focused, { type: 'focus', focused: false })
      focused = id
      workspace?.send(id, { type: 'focus', focused: true })
      // An unfinished paste belongs only to the pane that began it.
      feed = keyboard((event) => {
        if (event.type === 'detach') return end()
        if (id !== focused || !view) return
        if (event.type === 'paste') return void workspace?.send(id, event)
        // A switch and the first key for its destination can arrive together.
        for (const [i, text] of event.text.split('\x1c').entries()) {
          if (i) {
            const other = view.panes.find((p) => p.id !== focused)
            if (other) workspace?.focus(other.id)
          }
          if (text) workspace?.send(focused, { type: 'input', text })
        }
      })
    }
    draw()
  }
  const raw = stdin.isRaw
  let failed = false
  const input = (chunk: string) => {
    try {
      feed?.(chunk)
    } catch {
      failed = true
      end()
    }
  }
  const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'] as const
  workspace = await openPanes(options, update)
  try {
    for (const signal of signals) process.once(signal, end)
    stdin.setRawMode(true)
    stdin.setEncoding('utf8')
    stdin.on('data', input).once('end', end)
    stdout.on('resize', draw)
    stdout.write('\x1b[?1049h\x1b[?2004h')
    draw()
    await workspace.closed
  } finally {
    stopped = true
    for (const signal of signals) process.off(signal, end)
    stdin.off('data', input).off('end', end).pause()
    stdin.setRawMode(raw)
    stdout.off('resize', draw).off('drain', drain)
    stdout.write(
      (images?.clear() ?? '') + '\x1b[0m\x1b[?25h\x1b[?2004l\x1b[?1049l',
    )
    await workspace.close()
  }
  if (failed) throw Error('Pane input rejected')
}

export async function paneCommand(args: string[]) {
  const at = args.indexOf('--')
  const { values } = parseArgs({
    args: at < 0 ? args : args.slice(0, at),
    options: {
      project: { type: 'string', short: 'p' },
      'terminal-browser': { type: 'string' },
      'allow-input': { type: 'boolean' },
      kitty: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) return console.log(help)
  const browser = values['terminal-browser']
  if (
    !browser ||
    values.project === '' ||
    at === args.length - 1 ||
    (values['allow-input'] && at === -1)
  )
    throw Error(
      'Use potty panes --help to choose a trusted browser and optional agent',
    )
  await interactive(
    {
      root: values.project ?? process.cwd(),
      browser,
      allowInput: values['allow-input'],
      agent: at < 0 ? undefined : args.slice(at + 1),
    },
    values.kitty,
  )
}
