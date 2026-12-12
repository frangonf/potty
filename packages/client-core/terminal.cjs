// Browser-only client: receives screen snapshots, never PTY bytes.
function keyBytes(event) {
  if (event.isComposing || event.metaKey || event.altKey) return null
  if (event.ctrlKey) {
    const key = event.key.toLowerCase()
    if (/^[a-z]$/.test(key)) return String.fromCharCode(key.charCodeAt(0) - 96)
    return key === ' ' ? '\0' : null
  }
  return (
    {
      Enter: '\r',
      Backspace: '\x7f',
      Tab: '\t',
      Escape: '\x1b',
      ArrowUp: '\x1b[A',
      ArrowDown: '\x1b[B',
      ArrowRight: '\x1b[C',
      ArrowLeft: '\x1b[D',
      Home: '\x1b[H',
      End: '\x1b[F',
      Delete: '\x1b[3~',
    }[event.key] ?? null
  )
}
module.exports = { keyBytes, fontStack }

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

function accessibleText(snapshot) {
  // visibleLines contains the raw text even for SGR 8. Rebuild only affected
  // rows using cell positions, since JS string offsets differ from columns.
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

function mountTerminal(container, send, options = {}) {
  const doc = container.ownerDocument,
    win = doc.defaultView
  const root = doc.createElement('div')
  root.className = 'potty-terminal'
  root.style.cssText =
    'height:100%;min-height:140px;display:flex;flex-direction:column;background:#111820;color:#d8e4ed;padding:12px;border-radius:8px;box-sizing:border-box;'
  const status = doc.createElement('div')
  status.style.cssText = 'font:12px system-ui;color:#8eb3c5;margin-bottom:10px;'
  status.textContent = 'Starting test shell…'
  status.setAttribute('role', 'status')
  const area = doc.createElement('div')
  area.style.cssText =
    'position:relative;flex:1;min-height:80px;overflow:hidden;'
  const canvas = doc.createElement('canvas')
  canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;'
  canvas.setAttribute('aria-hidden', 'true')
  const input = doc.createElement('textarea')
  input.setAttribute('aria-label', 'Potty terminal input')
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
  footer.textContent =
    'Test shell · pane close detaches · plugin unload stops sessions · Ctrl+C interrupts'
  footer.style.cssText = 'font:11px system-ui;color:#8093a2;margin-top:10px;'
  root.append(status, area, footer)
  container.replaceChildren(root)
  const context = canvas.getContext('2d')
  const cellHeight = 23
  let font, cellWidth
  function setFont(family) {
    font = '16px ' + fontStack(family)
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
  let snapshot = null,
    lastSize = '',
    alive = true
  function draw() {
    if (!alive) return
    const width = area.clientWidth,
      height = area.clientHeight,
      scale = win.devicePixelRatio || 1
    canvas.width = Math.max(1, Math.floor(width * scale))
    canvas.height = Math.max(1, Math.floor(height * scale))
    context.setTransform(scale, 0, 0, scale, 0, 0)
    context.fillStyle = '#111820'
    context.fillRect(0, 0, width, height)
    if (!snapshot) return
    const cells = (snapshot.cells || []).filter(
      (cell) =>
        Number.isInteger(cell.row) &&
        Number.isInteger(cell.col) &&
        cell.row >= 0 &&
        cell.col >= 0 &&
        cell.row < snapshot.rows &&
        cell.col < snapshot.cols &&
        typeof cell.text === 'string',
    )
    const colors = (cell) => {
      let fg = cell.foreground || '#d8e4ed',
        bg = cell.background || '#111820'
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
      context.fillText(cell.text, x, y + 18)
      if (cell.underline) context.fillRect(x, y + 21, w, 1)
      if (cell.strikethrough) context.fillRect(x, y + 12, w, 1)
      context.globalAlpha = 1
    }
    if (snapshot.cursorVisible) {
      context.strokeStyle = doc.activeElement === input ? '#80d4b0' : '#536777'
      context.strokeRect(
        snapshot.cursorCol * cellWidth,
        snapshot.cursorRow * cellHeight,
        cellWidth,
        cellHeight,
      )
    }
  }
  function resize() {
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
  input.addEventListener('keydown', (event) => {
    const bytes = keyBytes(event)
    if (bytes !== null) {
      event.preventDefault()
      event.stopPropagation()
      send({ type: 'input', text: bytes })
    } else if (!event.metaKey && !event.altKey) event.stopPropagation()
  })
  input.addEventListener('input', (event) => {
    if (event.isComposing) return
    const text = input.value
    input.value = ''
    if (text) send({ type: 'input', text })
  })
  input.addEventListener('paste', (event) => {
    event.preventDefault()
    status.textContent = 'Paste is not supported in this first prototype.'
  })
  input.addEventListener('focus', draw)
  input.addEventListener('blur', draw)
  area.addEventListener('mousedown', (event) => {
    if (event.button !== 0) return
    // The canvas click's default action would undo the input focus below.
    event.preventDefault()
    input.focus()
  })
  const observer = new win.ResizeObserver(resize)
  observer.observe(area)
  return {
    render(next) {
      snapshot = next
      accessible.textContent = accessibleText(next)
      draw()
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
