// Shared between the Node PTY worker and a browser Worker.
import {
  Engine,
  type HeadlessTerminal,
  type Modifier,
  type TextColor,
} from '@gkoreli/ghostty-vt-js/headless'
import { TerminalGraphics } from './graphics.ts'
import { placeholder } from './image-frame.ts'
import wire from '../../protocol/src/wire.ts'
import type { Cell, CommandStatus, Snapshot } from '@potty/protocol'
import type { CreateTerminal } from './types.ts'

export const version = '1.1.0'

const styles = [
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'faint',
  'inverse',
  'invisible',
] as const
const modifierNames = ['shift', 'ctrl', 'alt'] as const
const modifiers = (mask = 0): Modifier[] =>
  modifierNames.filter((_, bit) => mask & (1 << bit))
const mouseButtons = {
  left: 'left',
  right: 'right',
  middle: 'middle',
  none: undefined,
  up: 'wheel-up',
  down: 'wheel-down',
} as const

// setTheme fills unspecified palette slots with the wrapper's colors. Retain
// the engine's original ANSI palette when changing the controller defaults.
const ansi = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
]
const shown = new TextEncoder().encode('\x1b[?999;1n')
const hidden = new TextEncoder().encode('\x1b[?999;2n')

// Copy only public status fields. Shell-supplied strings and index IDs stay off the wire.
function commandHistory(term: HeadlessTerminal): CommandStatus[] | undefined {
  const history = term.commands
  const latest = history?.running ?? history?.last()
  if (!history || !latest) return undefined
  const { id } = latest
  const commands: CommandStatus[] = []
  for (
    let ordinal = Math.max(1, id.ordinal - wire.MAX_COMMANDS + 1);
    ordinal <= id.ordinal;
    ordinal++
  ) {
    const command = history.get({ ...id, ordinal })
    if (command) {
      const { startedAt, endedAt, exitCode, outcome } = command
      commands.push({ ordinal, startedAt, endedAt, exitCode, outcome })
    }
  }
  if (history.running)
    commands.push({
      ordinal: id.ordinal,
      startedAt: history.running.startedAt,
      endedAt: null,
      exitCode: null,
      outcome: 'running',
    })
  return commands
}

function snapshot(term: HeadlessTerminal, images: TerminalGraphics): Snapshot {
  const screen = term.screen()
  const { columns, rows, cursor, buffer, modes, lines } = screen
  const graphics = images.graphics(screen)
  // Resolve palette references against the current terminal, including OSC 4 changes.
  let palette: readonly string[] | undefined
  function color(value: TextColor) {
    if (typeof value === 'string') return value
    palette ??= term.colors().palette
    return palette[value]
  }
  const cells: Cell[] = []
  const visibleLines = lines.map((line, row) => {
    for (const { x, width, cellWidth, text, style } of line.spans) {
      // Single-cell spans may hold a whole grapheme. Longer spans contain
      // one code point per cell. Expand directly into the sparse wire grid.
      const plain = Object.keys(style).length === 0
      let col = x
      for (const glyph of width === cellWidth ? [text] : text) {
        if (glyph.startsWith(placeholder)) {
          if (style.background !== undefined)
            cells.push({
              row,
              col,
              width: cellWidth,
              text: ' ',
              background: color(style.background),
            })
        } else if (!plain || glyph !== ' ') {
          const cell: Cell = { row, col, width: cellWidth, text: glyph }
          if (!plain) {
            if (style.foreground !== undefined)
              cell.foreground = color(style.foreground)
            if (style.background !== undefined)
              cell.background = color(style.background)
            for (const name of styles) if (style[name]) cell[name] = true
          }
          cells.push(cell)
        }
        col += cellWidth
      }
    }
    return { row, text: line.text.replace(/\u{10eeee}\p{M}*/gu, ' ').trimEnd() }
  })
  const commands = commandHistory(term)
  return {
    ...(commands && { commands }),
    ...(graphics && { graphics }),
    cols: columns,
    rows,
    cursorRow: cursor?.y ?? 0,
    cursorCol: cursor?.x ?? 0,
    cursorVisible: cursor?.visible ?? false,
    mouseTracking: modes.mouseTracking,
    isAltScreen: buffer === 'alternate',
    visibleLines,
    cells,
  }
}

export function makeAdapter(
  module: WebAssembly.Module,
  // Node's PTY binding requires Buffer for binary writes.
  Bytes: { from(data: ArrayLike<number>): Uint8Array } = Uint8Array,
  imageSource?: import('./kitty.ts').ImageSource,
): CreateTerminal {
  const engine = new Engine(module)
  const encoder = new TextEncoder()
  let epoch = 0
  return ({ cols, rows, scrollbackLimit }) => {
    const term = engine.createTerminal({
      columns: cols,
      rows,
      scrollback: scrollbackLimit,
      // Preserve observation order even if the system clock moves backwards.
      now: () => Math.floor(performance.timeOrigin + performance.now()),
    })
    if (term.engineVersion !== version) {
      term.dispose()
      throw new Error('Unexpected libghostty-vt version')
    }
    const palette = term.colors().palette
    const colors = Object.fromEntries(ansi.map((name, i) => [name, palette[i]]))
    let foreground = '#d8e4ed',
      background = '#111820',
      visible = true
    term.setTheme({ ...colors, foreground, background })
    term.trackCommands({
      sessionId: 'terminal',
      epoch: String(++epoch),
      capacity: wire.MAX_COMMANDS,
      maxTextLength: 0,
    })
    const replies = new Uint8Array(65536)
    let used = 0,
      overflow = false
    // Let the wrapper finish dispatching the batch. Never return a partial reply.
    function queue(bytes: Uint8Array) {
      if (overflow || used + bytes.length > replies.length) {
        overflow = true
        return
      }
      replies.set(bytes, used)
      used += bytes.length
    }
    function check() {
      if (overflow) throw new Error('Terminal reply limit exceeded')
    }
    // The pinned headless engine assumes a visible window. Only translate its
    // complete visibility replies. Never inspect PTY output or pasted text here.
    term.onReply((reply) => {
      if (
        !visible &&
        reply.length === shown.length &&
        reply.every((byte, i) => byte === shown[i])
      )
        queue(hidden)
      else queue(reply)
    })
    const pictures = new TerminalGraphics(term, queue, imageSource)
    return {
      held: () => pictures.held(),
      hasImages: () => pictures.active,
      nextFrame: () => (visible ? pictures.next : undefined),
      feed(data) {
        pictures.feed(typeof data === 'string' ? encoder.encode(data) : data)
        check()
      },
      resize(cols, rows, cellPixels) {
        term.resize(cols, rows, cellPixels)
        check()
      },
      configure(view, resizePty) {
        const { cols, rows } = view
        const width = view.cellWidth ?? term.cellPixels.width
        const height = view.cellHeight ?? term.cellPixels.height
        const resized =
          term.columns !== cols ||
          term.rows !== rows ||
          term.cellPixels.width !== width ||
          term.cellPixels.height !== height
        if (resized) {
          const pixels =
            width && height
              ? { width: width * cols, height: height * rows }
              : undefined
          if (resizePty(pixels) === false) return false
          term.resize(cols, rows, { width, height })
        }
        const nextForeground = view.foreground ?? foreground
        const nextBackground = view.background ?? background
        const recolor =
          foreground !== nextForeground || background !== nextBackground
        if (recolor) {
          foreground = nextForeground
          background = nextBackground
          term.setTheme({ ...colors, foreground, background })
        }
        const nextVisible = view.visible ?? visible
        const changed = visible !== nextVisible
        if (changed) {
          visible = nextVisible
          if (term.vt.getMode(2033, false)) queue(visible ? shown : hidden)
        }
        check()
        return resized || recolor || changed
      },
      snapshot: () => snapshot(term, pictures),
      readReplies() {
        check()
        const result = Bytes.from(replies.subarray(0, used))
        used = 0
        return result
      },
      scroll(delta) {
        term.scroll(delta)
      },
      bottom() {
        term.scroll('bottom')
      },
      focus(focused) {
        return new TextDecoder().decode(term.encode({ type: 'focus', focused }))
      },
      encodeKey(code, mods, text = '', action) {
        return Bytes.from(
          term.encode({
            type: 'key',
            code,
            text,
            action,
            modifiers: modifiers(mods),
          }),
        )
      },
      encodeMouse(
        { action, button, x, y, pixelX, pixelY, mods },
        { geometry },
      ) {
        let col = Math.floor(x / geometry.cellWidth)
        let row = Math.floor(y / geometry.cellHeight)
        const { width, height } = term.cellPixels
        if (pixelX !== undefined && pixelY !== undefined && width && height) {
          // A delayed pointer must not target a different cell after a resize.
          if (
            Math.floor(pixelX / width) !== col ||
            Math.floor(pixelY / height) !== row
          )
            return Bytes.from([])
          // Headless maps a cell to (cell + 0.5) * pitch. Invert that transform
          // before Ghostty applies tracking, motion suppression and wire format.
          col = pixelX / width - 0.5
          row = pixelY / height - 0.5
        }
        return Bytes.from(
          term.encode({
            type: 'mouse',
            action: action === 'motion' ? 'move' : action,
            button: mouseButtons[button],
            x: col,
            y: row,
            modifiers: modifiers(mods),
          }),
        )
      },
      paste(text) {
        const bytes = term.paste(text)
        if (!bytes) return 'refused'
        if (!bytes.length) return 'empty'
        queue(bytes)
        check()
        return 'pasted'
      },
      dispose() {
        pictures.dispose()
        term.dispose()
      },
    }
  }
}
