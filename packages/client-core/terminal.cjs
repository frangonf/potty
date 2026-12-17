// Browser-only client: receives screen snapshots, never PTY bytes.
/** @import { Cell, Snapshot, TerminalInput } from '@potty/protocol' */
/** @import { Appearance, KeyInput, MountOptions, Screen } from './src/index.ts' */
/** @typedef {Extract<TerminalInput, { type: 'mouse' }>} Mouse */
/** @typedef {Extract<TerminalInput, { type: 'key' }>} Key */

/** @param {Partial<Pick<MouseEvent, 'shiftKey' | 'ctrlKey' | 'altKey'>>} e */
function modifiers(e) {
  return (e.shiftKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.altKey ? 4 : 0)
}
/**
 * @param {KeyInput} e
 * @returns {Key | null}
 */
function keyEvent(e) {
  if (
    e.isComposing ||
    e.keyCode === 229 ||
    e.metaKey ||
    e.getModifierState?.('AltGraph') ||
    ['Dead', 'Process'].includes(e.key)
  )
    return null
  const code = e.code || e.key
  const special =
    /^(?:Enter|Tab|Escape|Backspace|Arrow(?:Up|Down|Left|Right)|Home|End|Insert|Delete|PageUp|PageDown|F(?:[1-9]|1[0-9]|2[0-4]))$/.test(
      code,
    )
  const printable =
    /^(?:Key[A-Z]|Digit[0-9]|Space|BracketLeft|BracketRight|Backquote|Backslash|Semicolon|Quote|Comma|Period|Slash|Minus|Equal)$/.test(
      code,
    )
  if (!special && !printable) return null
  const text =
    printable && Array.from(e.key).length === 1 && !e.ctrlKey
      ? e.key
      : undefined
  if (printable && !text && !e.ctrlKey) return null
  return {
    type: 'key',
    code,
    mods: modifiers(e),
    action: e.repeat ? 'repeat' : 'press',
    ...(text ? { text } : {}),
  }
}
module.exports = { keyEvent, fontStack }

// Nerd Font icons are Private Use Area glyphs. Browsers do not fall back to an
// installed Nerd Font for them, so the stack names the symbols font explicitly.
const FALLBACK_FONTS =
  '"Symbols Nerd Font Mono", "Symbols Nerd Font", ui-monospace, SFMono-Regular, Menlo, monospace'
const GENERIC_FONTS = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'emoji',
  'math',
  'fangsong',
  'ui-monospace',
  'ui-serif',
  'ui-sans-serif',
  'ui-rounded',
])
/** @param {string | undefined} family */
function fontStack(family) {
  if (typeof family !== 'string' || /[;{}<>\\\n\r]/.test(family)) family = ''
  const names = family
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) =>
      /^(["']).*\1$/.test(name) || GENERIC_FONTS.has(name.toLowerCase())
        ? name
        : '"' + name.replace(/["']/g, '') + '"',
    )
  return [...names, FALLBACK_FONTS].join(', ')
}
const FONT_PROBE = 'M\ue0b0\uf015'

/** @param {Snapshot} snapshot */
function accessibleText(snapshot) {
  // visibleLines contains the raw text even for SGR 8. Rebuild only affected
  // rows using cell positions, since JS string offsets differ from columns.
  /** @type {Map<number, string[]>} */
  const concealed = new Map()
  for (const cell of snapshot.cells)
    if (cell.invisible && !concealed.has(cell.row))
      concealed.set(cell.row, Array(snapshot.cols).fill(' '))
  if (concealed.size)
    for (const cell of snapshot.cells) {
      const row = concealed.get(cell.row)
      if (!row || !cell.width) continue
      row[cell.col] = cell.invisible ? ' '.repeat(cell.width) : cell.text
      if (cell.width === 2) row[cell.col + 1] = ''
    }
  return snapshot.visibleLines
    .map((line) => concealed.get(line.row)?.join('').trimEnd() ?? line.text)
    .join('\n')
}

/**
 * @param {HTMLElement} container
 * @param {(input: TerminalInput) => boolean | void} send
 * @param {MountOptions} [options]
 * @returns {Screen}
 */
function mountTerminal(container, send, options = {}) {
  const doc = container.ownerDocument,
    win = /** @type {Window & typeof globalThis} */ (doc.defaultView)
  const root = doc.createElement('div')
  root.className = 'potty-terminal'
  root.style.cssText =
    'height:100%;min-height:140px;display:flex;flex-direction:column;background:#111820;color:#d8e4ed;padding:12px;border-radius:8px;box-sizing:border-box;'
  const status = doc.createElement('div')
  status.style.cssText = 'font:12px system-ui;color:#8eb3c5;margin-bottom:10px;'
  status.textContent = options.replay
    ? 'Offline replay · Read only'
    : 'Connecting…'
  status.setAttribute('role', 'status')
  const area = doc.createElement('div')
  area.style.cssText =
    'position:relative;flex:1;min-height:80px;overflow:hidden;'
  const canvas = doc.createElement('canvas')
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;'
  canvas.setAttribute('aria-hidden', 'true')
  const input = doc.createElement('textarea')
  input.setAttribute(
    'aria-label',
    options.replay ? 'Replay selection' : 'Potty terminal input',
  )
  if (options.replay) input.readOnly = true
  input.setAttribute('autocapitalize', 'off')
  input.setAttribute('autocomplete', 'off')
  input.spellcheck = false
  input.style.cssText =
    'position:absolute;left:0;top:0;width:1px;height:1px;opacity:0;padding:0;'
  const accessible = doc.createElement('pre')
  accessible.setAttribute('aria-label', 'Terminal screen')
  accessible.style.cssText =
    'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);'
  area.append(canvas, input, accessible)
  const footer = doc.createElement('div')
  footer.textContent = options.replay
    ? 'Drag to select · Ctrl+Shift+C to copy'
    : 'Shift-drag to select · Ctrl+Shift+C to copy · Ctrl+C interrupts'
  footer.style.cssText = 'font:11px system-ui;color:#8093a2;margin-top:10px;'
  root.append(status, area, footer)
  container.replaceChildren(root)
  const context = /** @type {CanvasRenderingContext2D} */ (
    canvas.getContext('2d')
  )
  /** @type {number} */
  let cellHeight
  /** @type {number} */
  let fontSize
  /** @type {string} */
  let background
  /** @type {string} */
  let foreground
  /** @type {Appearance['cursor']} */
  let cursor
  /** @param {Appearance} config */
  function appearance(config) {
    fontSize = config.fontSize || 16
    cellHeight = fontSize + 7
    cursor = config.cursor
    background = '#111820'
    foreground = '#d8e4ed'
    if (config.palette === 'paper') {
      background = '#faf8f2'
      foreground = '#212934'
    }
    if (config.palette === 'obsidian') {
      const css = win.getComputedStyle?.(container)
      foreground = css?.getPropertyValue('--text-normal').trim() || foreground
      background =
        css?.getPropertyValue('--background-primary').trim() || background
    }
    root.style.background = background
    root.style.color = foreground
    status.style.color = footer.style.color = foreground
  }
  appearance(options)
  const search = doc.createElement('input')
  search.type = 'search'
  search.hidden = true
  search.placeholder = 'Find on screen · Esc to close'
  search.setAttribute('aria-label', 'Find on terminal screen')
  root.append(search)
  search.addEventListener('input', () => paint())
  search.addEventListener('keydown', (e) => {
    e.stopPropagation()
    if (e.key === 'Escape') {
      search.hidden = true
      search.value = ''
      input.focus()
      paint()
    }
  })
  /** @type {string} */
  let font
  /** @type {number} */
  let cellWidth
  /** @param {string | undefined} family */
  function setFont(family) {
    options.fontFamily = family
    font = fontSize + 'px ' + fontStack(family)
    context.font = font
    cellWidth = context.measureText('M').width
    // Installed fonts can finish loading after the first measurement.
    doc.fonts
      ?.load(font, FONT_PROBE)
      .then(() => {
        if (!alive) return
        context.font = font
        cellWidth = context.measureText('M').width
        resize()
      })
      .catch(() => {})
  }
  setFont(options.fontFamily)
  /** @type {Snapshot | null} */
  let snapshot = null
  let lastSize = '',
    alive = true
  // A selection is a pair of cell indexes. Both are set or both are null.
  /** @type {number | null} */
  let start = null
  /** @type {number | null} */
  let end = null
  /** @type {Mouse['button'] | 'select' | null} */
  let drag = null
  let painting = false
  /**
   * @param {number} row
   * @param {number} cols
   * @returns {[number, number]}
   */
  function range(row, cols) {
    const from = Math.min(start ?? 0, end ?? 0) - row * cols,
      to = Math.max(start ?? 0, end ?? 0) - row * cols
    return [Math.max(0, from), Math.min(cols, to + 1)]
  }
  function selection() {
    if (start === null || !snapshot) return ''
    const { cells, cols, rows } = snapshot
    const result = []
    /** @type {string[][]} */
    const lines = Array.from({ length: rows }, () => Array(cols).fill(' '))
    for (const c of cells) {
      if (!c.width) continue
      const line = /** @type {string[]} */ (lines[c.row])
      line[c.col] = c.invisible ? ' ' : c.text
      if (c.width === 2) line[c.col + 1] = ''
    }
    for (const [row, line] of lines.entries()) {
      const [a, b] = range(row, cols)
      if (b > a)
        result.push(
          line
            .slice(a > 0 && line[a] === '' ? a - 1 : a, b)
            .join('')
            .trimEnd(),
        )
    }
    return result.join('\n')
  }
  function paint() {
    if (painting || !alive) return
    if (!win.requestAnimationFrame) return draw()
    painting = true
    win.requestAnimationFrame(() => {
      painting = false
      draw()
    })
  }
  function draw() {
    if (!alive) return
    const width = area.clientWidth,
      height = area.clientHeight,
      scale = win.devicePixelRatio || 1
    canvas.width = Math.max(1, Math.floor(width * scale))
    canvas.height = Math.max(1, Math.floor(height * scale))
    context.setTransform(scale, 0, 0, scale, 0, 0)
    context.fillStyle = background
    context.fillRect(0, 0, width, height)
    if (!snapshot) return
    const { cols, rows } = snapshot
    const cells = (snapshot.cells || []).filter(
      (cell) =>
        Number.isInteger(cell.row) &&
        Number.isInteger(cell.col) &&
        cell.row >= 0 &&
        cell.col >= 0 &&
        cell.row < rows &&
        cell.col < cols &&
        typeof cell.text === 'string',
    )
    /** @type {(cell: Cell) => [string, string]} */
    const colors = (cell) => {
      let fg = cell.foreground || foreground,
        bg = cell.background || background
      return cell.inverse ? [bg, fg] : [fg, bg]
    }
    // Backgrounds first, so a wide icon is not covered by the next cell's background.
    for (const cell of cells) {
      context.fillStyle = colors(cell)[1]
      context.fillRect(
        cell.col * cellWidth,
        cell.row * cellHeight,
        Math.max(1, cell.width || 1) * cellWidth,
        cellHeight,
      )
    }
    for (const cell of cells) {
      if (cell.invisible) continue
      const x = cell.col * cellWidth,
        y = cell.row * cellHeight,
        w = Math.max(1, cell.width || 1) * cellWidth
      context.fillStyle = colors(cell)[0]
      context.globalAlpha = cell.faint ? 0.6 : 1
      context.font =
        (cell.italic ? 'italic ' : '') + (cell.bold ? 'bold ' : '') + font
      context.fillText(cell.text, x, y + fontSize + 2)
      if (cell.underline) context.fillRect(x, y + cellHeight - 2, w, 1)
      if (cell.strikethrough)
        context.fillRect(x, y + Math.ceil(cellHeight / 2), w, 1)
      context.globalAlpha = 1
    }
    if (start !== null) {
      context.fillStyle = 'rgba(99,165,248,0.36)'
      for (let row = 0; row < rows; row++) {
        const [a, b] = range(row, cols)
        if (b > a)
          context.fillRect(
            a * cellWidth,
            row * cellHeight,
            (b - a) * cellWidth,
            cellHeight,
          )
      }
    }
    if (search.value) {
      const query = search.value.toLowerCase()
      context.fillStyle = 'rgba(254,182,32,0.28)'
      ;(accessible.textContent ?? '').split('\n').forEach((line, i) => {
        if (line.toLowerCase().includes(query))
          context.fillRect(0, i * cellHeight, width, cellHeight)
      })
    }
    if (snapshot.cursorVisible) {
      input.style.left = snapshot.cursorCol * cellWidth + 'px'
      input.style.top = snapshot.cursorRow * cellHeight + 'px'
      context.strokeStyle = doc.activeElement === input ? '#80d4b0' : '#536777'
      context.strokeRect(
        snapshot.cursorCol * cellWidth,
        snapshot.cursorRow * cellHeight +
          (cursor === 'underline' ? cellHeight - 2 : 0),
        cursor === 'beam' ? 1 : cellWidth,
        cursor === 'underline' ? 1 : cellHeight,
      )
    }
  }
  function resize() {
    // ResizeObserver can fire after DOM removal and before React cleanup.
    // An invisible view has no grid to report to the running PTY.
    if (
      !alive ||
      area.isConnected === false ||
      !area.clientWidth ||
      !area.clientHeight
    )
      return
    const cols = Math.max(
      2,
      Math.min(240, Math.floor(area.clientWidth / cellWidth)),
    )
    const rows = Math.max(
      2,
      Math.min(100, Math.floor(area.clientHeight / cellHeight)),
    )
    const size = cols + ':' + rows
    if (size !== lastSize) {
      // Font loading and ResizeObserver can run before the session attaches.
      if (send({ type: 'resize', cols, rows }) !== false) lastSize = size
    }
    draw()
  }
  /**
   * @param {'input' | 'paste'} type
   * @param {string | undefined} text
   */
  function writeText(type, text) {
    if (!text) return
    if (
      new TextEncoder().encode(text).length > 16384 ||
      new TextEncoder().encode(JSON.stringify(text)).length > 65000
    ) {
      status.textContent =
        'Text exceeds the input limit. Send a smaller selection.'
      return
    }
    send({ type, text })
  }
  /** @type {Map<string, Key>} */
  const pressed = new Map()
  async function copy() {
    const text = selection()
    if (!text) return
    try {
      await win.navigator.clipboard.writeText(text)
    } catch {
      status.textContent = 'Clipboard access failed.'
    }
  }
  input.addEventListener('keydown', (e) => {
    if (
      (e.metaKey || (e.ctrlKey && e.shiftKey)) &&
      e.key.toLowerCase() === 'c' &&
      start !== null
    ) {
      e.preventDefault()
      e.stopPropagation()
      void copy()
      return
    }
    if (options.replay) return
    if (
      (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'v') ||
      (e.shiftKey && e.key === 'Insert')
    ) {
      e.preventDefault()
      e.stopPropagation()
      void (async () => {
        try {
          const text = await win.navigator.clipboard.readText()
          if (alive) writeText('paste', text)
        } catch {
          status.textContent = 'Clipboard access failed.'
        }
      })()
      return
    }
    if (e.shiftKey && ['PageUp', 'PageDown'].includes(e.key)) {
      e.preventDefault()
      e.stopPropagation()
      send({
        type: 'scroll',
        delta: (snapshot?.rows || 24) * (e.key === 'PageUp' ? -1 : 1),
      })
      return
    }
    const key = keyEvent(e)
    if (key) {
      e.preventDefault()
      e.stopPropagation()
      pressed.set(key.code, key)
      send(key)
    } else if (!e.metaKey && !e.altKey) e.stopPropagation()
  })
  input.addEventListener('keyup', (e) => {
    const code = e.code || e.key,
      key = pressed.get(code)
    if (key) {
      pressed.delete(code)
      send({ ...key, action: 'release' })
    }
  })
  function commit() {
    const text = input.value
    input.value = ''
    writeText('input', text)
  }
  input.addEventListener('input', (e) => {
    if (!(/** @type {InputEvent} */ (e).isComposing)) commit()
  })
  input.addEventListener('compositionend', commit)
  input.addEventListener('paste', (e) => {
    if (options.replay) return
    e.preventDefault()
    e.stopPropagation()
    writeText('paste', e.clipboardData?.getData('text/plain'))
  })
  input.addEventListener('copy', (e) => {
    if (start === null) return
    e.preventDefault()
    e.clipboardData?.setData('text/plain', selection())
  })
  for (const name of ['focus', 'blur'])
    input.addEventListener(name, () => {
      if (name === 'blur') pressed.clear()
      send({ type: 'focus', focused: name === 'focus' })
      paint()
    })
  /**
   * @param {MouseEvent} e
   * @param {Snapshot} frame
   */
  function position(e, frame) {
    return {
      x: Math.min(
        frame.cols - 1,
        Math.max(0, Math.floor(e.offsetX / cellWidth)),
      ),
      y: Math.min(
        frame.rows - 1,
        Math.max(0, Math.floor(e.offsetY / cellHeight)),
      ),
    }
  }
  /**
   * @param {MouseEvent} e
   * @param {Snapshot} frame
   * @param {Mouse['action']} action
   * @param {Mouse['button']} button
   */
  function mouse(e, frame, action, button) {
    send({
      type: 'mouse',
      ...position(e, frame),
      action,
      button,
      mods: modifiers(e),
    })
  }
  /**
   * @param {MouseEvent} e
   * @param {Snapshot} frame
   */
  function index(e, frame) {
    const { x, y } = position(e, frame)
    return y * frame.cols + x
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (!snapshot || e.button > 2) return
    const tracking = snapshot.mouseTracking && !e.shiftKey
    if (!tracking && e.button !== 0) return
    e.preventDefault()
    input.focus()
    canvas.setPointerCapture?.(e.pointerId)
    start = end = null
    if (tracking) {
      const button = /** @type {Mouse['button']} */ (
        ['left', 'middle', 'right'][e.button]
      )
      drag = button
      mouse(e, snapshot, 'press', button)
    } else {
      drag = 'select'
      start = end = index(e, snapshot)
    }
    paint()
  })
  canvas.addEventListener('pointermove', (e) => {
    if (!snapshot) return
    if (drag === 'select') {
      end = index(e, snapshot)
      paint()
    } else if (snapshot.mouseTracking && !e.shiftKey)
      mouse(e, snapshot, 'motion', drag || 'none')
  })
  /** @param {PointerEvent} e */
  function release(e) {
    // A drag only starts on a rendered frame, and frames are never cleared.
    if (!drag || !snapshot) return
    if (drag === 'select') {
      end = index(e, snapshot)
      if (start === end) start = null
      paint()
    } else mouse(e, snapshot, 'release', drag)
    drag = null
  }
  canvas.addEventListener('pointerup', release)
  canvas.addEventListener('pointercancel', release)
  canvas.addEventListener('contextmenu', (e) => {
    if (snapshot?.mouseTracking && !e.shiftKey) e.preventDefault()
  })
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (options.replay || !snapshot || !e.deltaY || e.ctrlKey) return
      e.preventDefault()
      if (snapshot.mouseTracking && !e.shiftKey)
        mouse(e, snapshot, 'press', e.deltaY < 0 ? 'up' : 'down')
      else send({ type: 'scroll', delta: 3 * Math.sign(e.deltaY) })
    },
    { passive: false },
  )
  area.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return
    // The canvas click's default action would undo the input focus below.
    event.preventDefault()
    input.focus()
  })
  const observer = new win.ResizeObserver(resize)
  observer.observe(area)
  return {
    selection,
    copy,
    find() {
      search.hidden = false
      search.focus()
    },
    setAppearance(config) {
      appearance(config)
      setFont(options.fontFamily)
      resize()
    },
    render(next) {
      if (!drag) start = null
      snapshot = next
      accessible.textContent = accessibleText(next)
      paint()
    },
    status(text) {
      status.textContent = text
    },
    focus() {
      input.focus()
    },
    setFont(family) {
      setFont(family)
      resize()
    },
    resize,
    dispose() {
      alive = false
      observer.disconnect()
      root.remove()
    },
  }
}
module.exports.mountTerminal = mountTerminal
