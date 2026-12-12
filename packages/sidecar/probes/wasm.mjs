// Probe only. The wrapper has no public low-level effects/paste exports.
// Keep the two internal imports isolated from the packaged plugin.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  CellFlags,
  Ghostty,
  Key,
  KeyAction,
} from '@gkoreli/ghostty-vt-js/browser-terminal'
const root = new URL(import.meta.resolve('@gkoreli/ghostty-vt-js/package.json'))
const { installEffects } = await import(
  new URL('dist/browser-terminal/vt/effects.js', root)
)
const { pasteText } = await import(new URL('dist/wasm/paste.js', root))
const hashes = {
  '1.0.2': 'db63f0ed3525b5b562bdc80158bdca2bbdc1e978f8db5baf28d0db56b3fbdc2a',
  '1.1.0': '88a0576be140e0e2202b8308973f72dc4a218a0802f3223593fadcb816a2101b',
}
export function verifyModule(bytes, version) {
  if (createHash('sha256').update(bytes).digest('hex') !== hashes[version])
    throw new Error('Unexpected WASM checksum for ' + version)
}
export async function loadWasm(file) {
  const version = file ? '1.1.0' : '1.0.2'
  const bytes = readFileSync(
    file || new URL(import.meta.resolve('@gkoreli/ghostty-vt-js/wasm')),
  )
  verifyModule(bytes, version)
  const module = await WebAssembly.compile(bytes)
  return {
    version,
    createTerminal(options) {
      const engine = Ghostty.fromInstance(new WebAssembly.Instance(module, {}))
      if (engine.version !== version)
        throw new Error('Unexpected libghostty-vt version')
      return adapter(engine, options)
    },
  }
}

const flags = [
  'bold',
  'italic',
  'underline',
  'strikethrough',
  'faint',
  'inverse',
  'invisible',
].map((name) => [name, CellFlags[name.toUpperCase()]])
const hex = ({ r, g, b }) =>
  '#' + ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')
function snapshot(term) {
  term.update()
  const { cols, rows, renderState } = term
  const cursor = renderState.cursor
  const cells = [],
    visibleLines = []
  for (let row = 0; row < rows; row++) {
    let text = ''
    const line = renderState.getRow(row)
    for (let col = 0; col < cols; col++) {
      const c = line[col]
      if (!c.width) continue
      const value = c.graphemeLen
        ? term.getGraphemeString(row, col)
        : String.fromCodePoint(c.codepoint || 32)
      text += value
      if (!c.codepoint && !c.flags && !c.fg && !c.bg) continue
      const cell = { row, col, width: c.width, text: value }
      if (c.fg) cell.foreground = hex(c.fg)
      if (c.bg) cell.background = hex(c.bg)
      if (c.flags)
        for (const [name, mask] of flags) if (c.flags & mask) cell[name] = true
      cells.push(cell)
    }
    visibleLines.push({ row, text: text.trimEnd() })
  }
  return {
    cols,
    rows,
    cursorRow: cursor.y,
    cursorCol: cursor.x,
    cursorVisible: cursor.visible,
    isAltScreen: term.isAlternateScreen(),
    visibleLines,
    cells,
  }
}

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
  const replies = Buffer.alloc(65536)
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
      const result = Buffer.from(replies.subarray(0, used))
      used = 0
      return result
    },
    encodeKey(name) {
      if (name !== 'ArrowUp') throw new Error('Unsupported key in probe')
      return Buffer.from(
        key.encodeFor(term, {
          key: Key.ARROW_UP,
          action: KeyAction.PRESS,
          mods: 0,
        }),
      )
    },
    encodeMouse({ action, button, x, y }, { geometry }) {
      if (button !== 'left' || !['press', 'release'].includes(action))
        throw new Error('Unsupported mouse event in probe')
      mouse.syncFromTerminal(term.handle)
      mouse.setSize(geometry)
      // GhosttyMouseAction press/release, GhosttyMouseButton left.
      return Buffer.from(
        mouse.encode({
          action: action === 'press' ? 0 : 1,
          button: 1,
          mods: 0,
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
