// Shared between the Node PTY worker and a browser Worker.
import type {
  Ghostty,
  RenderCell,
  RGB,
  VtTerminal,
} from '@gkoreli/ghostty-vt-js/browser-terminal'

import type { Cell, Snapshot } from '@potty/protocol'

import type { Engine } from './src/engine.ts'

import type { Terminal, TerminalOptions } from './src/types.ts'

type Style =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strikethrough'
  | 'faint'
  | 'inverse'
  | 'invisible'

export function makeAdapter({
  CellFlags,
  Key,
  KeyAction,
  installEffects,
  pasteText,
  Bytes = Uint8Array,
}: Engine): (engine: Ghostty, options: TerminalOptions) => Terminal {
  const styles: Style[] = [
    'bold',
    'italic',
    'underline',
    'strikethrough',
    'faint',
    'inverse',
    'invisible',
  ]
  const flags = styles.map((name) => ({
    name,
    mask: CellFlags[name.toUpperCase() as Uppercase<Style>],
  }))

  const hex = ({ r, g, b }: RGB) =>
    '#' + ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')

  function snapshot(term: VtTerminal): Snapshot {
    term.update()
    const { cols, rows, renderState } = term
    const cursor = renderState.cursor

    const cells: Cell[] = []

    const visibleLines: Snapshot['visibleLines'] = []
    for (let row = 0; row < rows; row++) {
      let text = ''
      const line = renderState.getRow(row) as RenderCell[]
      for (let col = 0; col < cols; col++) {
        const c = line[col]
        if (!c?.width) continue
        const value = c.graphemeLen
          ? term.getGraphemeString(row, col)
          : String.fromCodePoint(c.codepoint || 32)
        text += value
        if (!c.codepoint && !c.flags && !c.fg && !c.bg) continue

        const cell: Cell = {
          row,
          col,
          width: c.width as Cell['width'],
          text: value,
        }
        if (c.fg) cell.foreground = hex(c.fg)
        if (c.bg) cell.background = hex(c.bg)
        if (c.flags)
          for (const { name, mask } of flags)
            if (c.flags & mask) cell[name] = true
        cells.push(cell)
      }
      visibleLines.push({ row, text: text.trimEnd() })
    }
    return {
      cols,
      rows,
      cursorRow: cursor.y,
      cursorCol: cursor.x,
      cursorVisible: cursor.hasValue && cursor.visible,
      mouseTracking: term.hasMouseTracking(),
      isAltScreen: term.isAlternateScreen(),
      visibleLines,
      cells,
    }
  }

  function adapter(
    engine: Ghostty,
    { cols, rows, scrollbackLimit }: TerminalOptions,
  ): Terminal {
    const term = engine.createTerminal({
      cols,
      rows,
      maxScrollback: scrollbackLimit,
    })
    const key = engine.createKeyEncoder()
    const mouse = engine.createMouseEncoder()
    // Callbacks run during parser execution. Only copy bytes here. Never
    // re-enter the terminal or let an exception cross the WASM callback.
    const replies = new Uint8Array(65536)
    let used = 0,
      overflow = false
    const effects = installEffects(engine.exports, term.handle, {
      onWritePty(bytes) {
        if (overflow || used + bytes.length > replies.length) {
          overflow = true
          return
        }
        replies.set(bytes, used)
        used += bytes.length
      },
    })
    function check() {
      if (overflow) throw new Error('Terminal reply limit exceeded')
    }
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
        if (!term.isAlternateScreen()) term.scrollViewportDelta(delta)
      },
      bottom() {
        term.scrollViewportBottom()
      },
      focus(focused) {
        return term.focusReport(focused)
      },
      encodeKey(code, mods = 0, text = '', action = 'press') {
        const name = code
          .replace(/^Key([A-Z])$/, '$1')
          .replace(/([a-z])([A-Z]|[0-9])/g, '$1_$2')
          .toUpperCase() as keyof typeof Key
        if (!Object.hasOwn(Key, name)) throw new Error('Unsupported key')
        return Bytes.from(
          key.encodeFor(term, {
            key: Key[name],
            action: KeyAction[action.toUpperCase() as Uppercase<typeof action>],
            mods,
            utf8: text,
            unshiftedCodepoint: code.startsWith('Key')
              ? code.slice(3).toLowerCase().codePointAt(0)
              : undefined,
          }),
        )
      },
      encodeMouse({ action, button, x, y, mods = 0 }, { geometry }) {
        mouse.syncFromTerminal(term.handle)
        mouse.setSize(geometry)
        mouse.setAnyButtonPressed(
          action !== 'release' && ['left', 'right', 'middle'].includes(button),
        )
        return Bytes.from(
          mouse.encode({
            action: mouseActions[action],
            button: mouseButtons[button],
            mods,
            x,
            y,
          }) ?? [],
        )
      },
      paste(text) {
        const result = pasteText(engine.exports, term.handle, {
          text,
          source: 'clipboard',
          allowUnsafe: false,
        })
        check()
        return result
      },
      dispose() {
        effects.dispose()
        mouse.dispose()
        key.dispose()
        term.dispose()
      },
    }
  }

  return adapter
}

const mouseActions = { press: 0, release: 1, motion: 2 } as const
const mouseButtons = {
  none: null,
  left: 1,
  right: 2,
  middle: 3,
  up: 4,
  down: 5,
} as const
