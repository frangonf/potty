// Shared between the Node PTY worker and a browser Worker.
import {
  Engine,
  type HeadlessTerminal,
  type Modifier,
  type TextColor,
} from '@gkoreli/ghostty-vt-js/headless'
import type { Cell, Snapshot } from '@potty/protocol'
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

function snapshot(term: HeadlessTerminal): Snapshot {
  const { columns, rows, cursor, buffer, modes, lines } = term.screen()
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
        if (!plain || glyph !== ' ') {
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
    return { row, text: line.text.trimEnd() }
  })
  return {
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
): CreateTerminal {
  const engine = new Engine(module)
  return ({ cols, rows, scrollbackLimit }) => {
    const term = engine.createTerminal({
      columns: cols,
      rows,
      scrollback: scrollbackLimit,
    })
    if (term.engineVersion !== version) {
      term.dispose()
      throw new Error('Unexpected libghostty-vt version')
    }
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
    term.onReply(queue)
    return {
      feed(data) {
        term.write(data)
        check()
      },
      resize(cols, rows) {
        term.resize(cols, rows)
        check()
      },
      snapshot: () => snapshot(term),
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
      encodeMouse({ action, button, x, y, mods }, { geometry }) {
        return Bytes.from(
          term.encode({
            type: 'mouse',
            action: action === 'motion' ? 'move' : action,
            button: mouseButtons[button],
            x: Math.floor(x / geometry.cellWidth),
            y: Math.floor(y / geometry.cellHeight),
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
        term.dispose()
      },
    }
  }
}
