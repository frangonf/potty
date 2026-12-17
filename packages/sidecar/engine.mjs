// Shared between the Node PTY worker and a browser Worker.
/** @import { Ghostty, RenderCell, RGB, VtTerminal } from '@gkoreli/ghostty-vt-js/browser-terminal' */
/** @import { Cell, Snapshot } from '@potty/protocol' */
/** @import { Engine } from './src/engine.ts' */
/** @import { Terminal, TerminalOptions } from './src/types.ts' */
/** @typedef {'bold' | 'italic' | 'underline' | 'strikethrough' | 'faint' | 'inverse' | 'invisible'} Style */

/**
 * @param {Engine} engine
 * @returns {(engine: Ghostty, options: TerminalOptions) => Terminal}
 */
export function makeAdapter({
  CellFlags,
  Key,
  KeyAction,
  installEffects,
  pasteText,
  Bytes = Uint8Array,
}) {
  /** @type {Style[]} */
  const styles = [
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
    mask: CellFlags[/** @type {Uppercase<Style>} */ (name.toUpperCase())],
  }))
  /** @param {RGB} color */
  const hex = ({ r, g, b }) =>
    '#' + ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')
  /**
   * @param {VtTerminal} term
   * @returns {Snapshot}
   */
  function snapshot(term) {
    term.update()
    const { cols, rows, renderState } = term
    const cursor = renderState.cursor
    /** @type {Cell[]} */
    const cells = []
    /** @type {Snapshot['visibleLines']} */
    const visibleLines = []
    for (let row = 0; row < rows; row++) {
      let text = ''
      const line = /** @type {RenderCell[]} */ (renderState.getRow(row))
      for (let col = 0; col < cols; col++) {
        const c = line[col]
        if (!c?.width) continue
        const value = c.graphemeLen
          ? term.getGraphemeString(row, col)
          : String.fromCodePoint(c.codepoint || 32)
        text += value
        if (!c.codepoint && !c.flags && !c.fg && !c.bg) continue
        /** @type {Cell} */
        const cell = {
          row,
          col,
          width: /** @type {Cell['width']} */ (c.width),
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

  /**
   * @param {Ghostty} engine
   * @param {TerminalOptions} options
   * @returns {Terminal}
   */
  function adapter(engine, { cols, rows, scrollbackLimit }) {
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
        const name = /** @type {keyof typeof Key} */ (
          code
            .replace(/^Key([A-Z])$/, '$1')
            .replace(/([a-z])([A-Z]|[0-9])/g, '$1_$2')
            .toUpperCase()
        )
        if (!Object.hasOwn(Key, name)) throw new Error('Unsupported key')
        return Bytes.from(
          key.encodeFor(term, {
            key: Key[name],
            action:
              KeyAction[
                /** @type {Uppercase<typeof action>} */ (action.toUpperCase())
              ],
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

const mouseActions = /** @type {const} */ ({ press: 0, release: 1, motion: 2 })
const mouseButtons = /** @type {const} */ ({
  none: null,
  left: 1,
  right: 2,
  middle: 3,
  up: 4,
  down: 5,
})
