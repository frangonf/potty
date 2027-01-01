// Browser-only client: receives screen snapshots, never PTY bytes.
import { ImageLayers, createGraphicsRenderer } from './graphics.ts'
import type { Snapshot, TerminalInput, TerminalResize } from '@potty/protocol'

import type {
  Appearance,
  KeyInput,
  MountOptions,
  Screen,
  TerminalLink,
} from './index.ts'

type Mouse = Extract<TerminalInput, { type: 'mouse' }>

type Key = Extract<TerminalInput, { type: 'key' }>

const modifierKey = /^(?:Shift|Control|Alt)(?:Left|Right)$/

function modifiers(
  e: Partial<Pick<MouseEvent, 'shiftKey' | 'ctrlKey' | 'altKey'>>,
) {
  return (e.shiftKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.altKey ? 4 : 0)
}

function keyEvent(e: KeyInput): Key | null {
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
  if (!special && !printable && !modifierKey.test(code)) return null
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

function fontStack(family: string | undefined) {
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

function accessibleText(snapshot: Snapshot) {
  // visibleLines contains the raw text even for SGR 8. Rebuild only affected
  // rows using cell positions, since JS string offsets differ from columns.

  const concealed: Map<number, string[]> = new Map()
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

function mountTerminal(
  container: HTMLElement,
  forward: (input: TerminalInput) => boolean | void,
  options: MountOptions = {},
): Screen {
  let alive = true
  const send = (input: TerminalInput) =>
    alive && !options.replay && forward(input)
  const doc = container.ownerDocument,
    win = doc.defaultView as Window & typeof globalThis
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
  const images = new ImageLayers(doc)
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
  const help = options.replay
    ? 'Drag to select · Ctrl+Shift+C to copy'
    : 'Shift-drag to select · Ctrl+Shift+C to copy · Ctrl+C interrupts'
  footer.textContent = help
  footer.style.cssText = 'font:11px system-ui;color:#8093a2;margin-top:10px;'
  root.append(status, area, footer)
  container.replaceChildren(root)
  const context = canvas.getContext('2d') as CanvasRenderingContext2D

  let fontSize: number

  let background: string

  let foreground: string

  let cursor: Appearance['cursor']

  // Canvas resolves named colors, short hex and rgb() locally. Never send
  // arbitrary CSS or a translucent color through the controller channel.
  function opaque(color: string | undefined, fallback: string) {
    context.fillStyle = fallback
    context.fillStyle = color?.trim() || fallback
    return /^#[\da-fA-F]{6}$/.test(context.fillStyle)
      ? context.fillStyle.toLowerCase()
      : fallback
  }
  function colors(palette: Appearance['palette']) {
    background = '#111820'
    foreground = '#d8e4ed'
    if (palette === 'paper') {
      background = '#faf8f2'
      foreground = '#212934'
    }
    if (palette === 'obsidian') {
      const css = win.getComputedStyle?.(container)
      foreground = opaque(css?.getPropertyValue('--text-normal'), foreground)
      background = opaque(
        css?.getPropertyValue('--background-primary'),
        background,
      )
    }
    root.style.background = background
    root.style.color = foreground
    status.style.color = footer.style.color = foreground
  }
  let theme: MutationObserver | undefined
  function appearance(config: Appearance) {
    fontSize = config.fontSize || 16
    cursor = config.cursor
    theme?.disconnect()
    theme = undefined
    colors(config.palette)
    if (config.palette === 'obsidian' && win.MutationObserver) {
      theme = new win.MutationObserver(() => {
        colors('obsidian')
        resize()
      })
      for (const host of [doc.documentElement, doc.body])
        if (host)
          theme.observe(host, {
            attributeFilter: ['class', 'style', 'data-theme'],
          })
    }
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

  let font: string

  let scale: number,
    cellWidth: number,
    cellHeight: number,
    pixelWidth: number,
    pixelHeight: number
  let resolution: MediaQueryList | undefined
  function measure() {
    const ratio = win.devicePixelRatio || 1
    if (scale !== ratio) {
      scale = ratio
      // Moving a window across displays need not resize its CSS box.
      resolution?.removeEventListener('change', resize)
      resolution = win.matchMedia?.('(resolution: ' + scale + 'dppx)')
      resolution?.addEventListener('change', resize)
    }
    // Snap the pitch once. Painting, hit testing, CSI replies and PTYs must
    // agree at the far edge of a grid even for fractional CSS measurements.
    const pitch = (css: number) =>
      Math.min(256, Math.max(1, Math.round(css * scale)))
    context.font = font
    pixelWidth = pitch(context.measureText('M').width)
    pixelHeight = pitch(fontSize + 7)
    cellWidth = pixelWidth / scale
    cellHeight = pixelHeight / scale
  }

  function setFont(family: string | undefined) {
    options.fontFamily = family
    font = fontSize + 'px ' + fontStack(family)
    measure()
    // Installed fonts can finish loading after the first measurement.
    doc.fonts
      ?.load(font, FONT_PROBE)
      .then(() => {
        if (!alive) return
        resize()
      })
      .catch(() => {})
  }
  setFont(options.fontFamily)

  let snapshot: Snapshot | null = null
  let last: TerminalResize | undefined
  // A selection is a pair of cell indexes. Both are set or both are null.

  let start: number | null = null

  let end: number | null = null

  let drag: Mouse['button'] | 'select' | null = null
  let painting = false
  let links: readonly TerminalLink[] = []
  const targets = new Map<number, TerminalLink>()
  let candidate: { pointerId: number; link: TerminalLink } | undefined

  function hover(link?: TerminalLink) {
    canvas.style.cursor = link ? 'pointer' : ''
    canvas.title = link?.title ?? ''
  }
  function clearLinks() {
    if (targets.size) hover()
    targets.clear()
    candidate = undefined
  }
  function drawLinks(frame: Snapshot, cells: Snapshot['cells']) {
    targets.clear()
    if (
      !links.length ||
      options.replay ||
      frame.mouseTracking ||
      frame.isAltScreen
    )
      return
    const grid = new Map<number, string>()
    for (const cell of cells)
      if (cell.width === 1 && !cell.invisible)
        grid.set(cell.row * frame.cols + cell.col, cell.text)
    for (const link of links) {
      const { row, col, text } = link
      if (
        !Number.isInteger(row) ||
        !Number.isInteger(col) ||
        col < 0 ||
        row < 0 ||
        row >= frame.rows ||
        col + text.length > frame.cols ||
        !/^[!-~]+$/.test(text)
      )
        continue
      const first = row * frame.cols + col
      if (
        [...text].some(
          (char, i) => grid.get(first + i) !== char || targets.has(first + i),
        )
      )
        continue
      for (let i = 0; i < text.length; i++) targets.set(first + i, link)
      context.fillStyle = foreground
      context.fillRect(
        col * cellWidth,
        (row + 1) * cellHeight - 2,
        text.length * cellWidth,
        1,
      )
    }
  }

  function range(row: number, cols: number): [number, number] {
    const from = Math.min(start ?? 0, end ?? 0) - row * cols,
      to = Math.max(start ?? 0, end ?? 0) - row * cols
    return [Math.max(0, from), Math.min(cols, to + 1)]
  }
  function selection() {
    if (start === null || !snapshot) return ''
    const { cells, cols, rows } = snapshot
    const result = []

    const lines: string[][] = Array.from({ length: rows }, () =>
      Array(cols).fill(' '),
    )
    for (const c of cells) {
      if (!c.width) continue
      const line = lines[c.row] as string[]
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
      height = area.clientHeight
    canvas.width = Math.max(1, Math.floor(width * scale))
    canvas.height = Math.max(1, Math.floor(height * scale))
    context.setTransform(scale, 0, 0, scale, 0, 0)
    context.fillStyle = background
    context.fillRect(0, 0, width, height)
    images.update(snapshot?.graphics)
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

    // Paint every background before any glyph, including wide icons.
    images.backgrounds(context, cells, cellWidth, cellHeight, foreground)
    for (const cell of cells) {
      if (cell.invisible) continue
      const x = cell.col * cellWidth,
        y = cell.row * cellHeight,
        w = Math.max(1, cell.width || 1) * cellWidth
      context.fillStyle = cell.inverse
        ? cell.background || background
        : cell.foreground || foreground
      context.globalAlpha = cell.faint ? 0.6 : 1
      context.font =
        (cell.italic ? 'italic ' : '') + (cell.bold ? 'bold ' : '') + font
      context.fillText(cell.text, x, y + fontSize + 2)
      if (cell.underline) context.fillRect(x, y + cellHeight - 2, w, 1)
      if (cell.strikethrough)
        context.fillRect(x, y + Math.ceil(cellHeight / 2), w, 1)
      context.globalAlpha = 1
    }
    images.below(context, cellWidth, cellHeight, Infinity)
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
    // Keep the affordance legible on a selected or highlighted row.
    if (links.length) drawLinks(snapshot, cells)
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
  function report(size: TerminalResize) {
    if (JSON.stringify(size) === JSON.stringify(last)) return
    // Font loading and ResizeObserver can run before the session attaches.
    if (send(size) !== false) last = size
  }
  function resize() {
    // ResizeObserver can fire after DOM removal and before React cleanup.
    if (!alive || area.isConnected === false) return
    if (!area.clientWidth || !area.clientHeight) {
      if (last?.visible) report({ ...last, visible: false })
      return
    }
    measure()
    const cols = Math.max(
      2,
      Math.min(240, Math.floor((area.clientWidth * scale) / pixelWidth)),
    )
    const rows = Math.max(
      2,
      Math.min(100, Math.floor((area.clientHeight * scale) / pixelHeight)),
    )
    report({
      type: 'resize',
      cols,
      rows,
      cellWidth: pixelWidth,
      cellHeight: pixelHeight,
      foreground,
      background,
      visible: !doc.hidden,
    })
    draw()
  }

  function writeText(type: 'input' | 'paste', text: string | undefined) {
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

  const commandId = () => options.commandId?.()
  const pressed = new Map<string, { key: Key; id?: string }>()
  let composition: { id?: string } | undefined
  let tabExit = false
  let leaving = false
  const hint = 'Ctrl+Shift+F2 then Tab or Shift+Tab to leave the terminal'
  function ring(focused: boolean) {
    root.style.outline = focused ? '2px solid currentColor' : ''
    root.style.outlineOffset = focused ? '-3px' : ''
  }
  function arm(next: boolean) {
    leaving = next
    // Keep a wrapped footer from resizing the PTY and shifting its links
    // while the keyboard user is moving focus to them.
    footer.style.minHeight = next ? footer.offsetHeight + 'px' : ''
    footer.textContent = leaving
      ? 'Press Tab or Shift+Tab to leave the terminal.'
      : tabExit
        ? hint + ' · ' + help
        : help
  }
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
    if (composition || e.isComposing || e.keyCode === 229) return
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
    if (tabExit) {
      if (e.key === 'F2' && modifiers(e) === 3 && keyEvent(e)) {
        e.preventDefault()
        e.stopPropagation()
        if (!e.repeat) arm(!leaving)
        return
      }
      if (leaving && e.key !== 'Shift' && e.key !== 'Control') {
        arm(false)
        // Let the browser use the host's natural tab order in either
        // direction. Only this one Tab is reserved for focus movement.
        if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && keyEvent(e)) return
      }
    }
    if (
      (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'v') ||
      (e.shiftKey && e.key === 'Insert')
    ) {
      e.preventDefault()
      e.stopPropagation()
      // A repeated shortcut can arrive in a new view after focus changed.
      if (e.repeat && commandId() !== undefined) return
      void (async () => {
        try {
          const id = commandId()
          const text = await win.navigator.clipboard.readText()
          if (alive && id === commandId()) writeText('paste', text)
          else if (alive)
            status.textContent = 'Command changed. Paste discarded.'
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
      // Preserve native modifier handling for selection, IME and shortcuts.
      if (!modifierKey.test(key.code)) {
        e.preventDefault()
        e.stopPropagation()
      }
      const id = commandId()
      const held = pressed.get(key.code)
      // A scoped repeat requires a press accepted for this command.
      // Keep the accepted key for release if a later repeat is refused.
      if (e.repeat && held?.id !== id) return
      if (send(key) !== false) pressed.set(key.code, { key, id })
    } else if (!e.metaKey && !e.altKey) e.stopPropagation()
  })
  input.addEventListener('keyup', (e) => {
    const code = e.code || e.key,
      held = pressed.get(code)
    if (held) {
      pressed.delete(code)
      if (held.id === commandId())
        send({ ...held.key, action: 'release', mods: modifiers(e) })
    }
  })
  function commit(text = input.value) {
    input.value = ''
    const source = composition
    composition = undefined
    if (!source || source.id === commandId()) writeText('input', text)
  }
  input.addEventListener('compositionstart', () => {
    composition = { id: commandId() }
  })
  input.addEventListener('input', (e) => {
    if ((e as InputEvent).isComposing) composition ??= { id: commandId() }
    else if (!composition) commit()
  })
  input.addEventListener('compositionend', (e) => commit(e?.data))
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
      if (tabExit) {
        ring(name === 'focus')
        if (leaving) arm(false)
      }
      send({ type: 'focus', focused: name === 'focus' })
      paint()
    })

  function position(e: MouseEvent, frame: Snapshot) {
    // Client coordinates also work outside the canvas during pointer capture.
    const rect = canvas.getBoundingClientRect?.()
    const px = rect?.width
      ? ((e.clientX - rect.left) * canvas.width) / rect.width
      : e.offsetX * scale
    const py = rect?.height
      ? ((e.clientY - rect.top) * canvas.height) / rect.height
      : e.offsetY * scale
    const pixelX = Math.min(
      frame.cols * pixelWidth - 1,
      Math.max(0, Math.floor(px)),
    )
    const pixelY = Math.min(
      frame.rows * pixelHeight - 1,
      Math.max(0, Math.floor(py)),
    )
    return {
      x: Math.floor(pixelX / pixelWidth),
      y: Math.floor(pixelY / pixelHeight),
      pixelX,
      pixelY,
    }
  }

  function mouse(
    e: MouseEvent,
    frame: Snapshot,
    action: Mouse['action'],
    button: Mouse['button'],
  ) {
    return send({
      type: 'mouse',
      ...position(e, frame),
      action,
      button,
      mods: modifiers(e),
    })
  }

  function index(e: MouseEvent, frame: Snapshot) {
    const { x, y } = position(e, frame)
    return y * frame.cols + x
  }
  let dragCommand: string | undefined
  function hit(e: PointerEvent, frame: Snapshot) {
    if (
      !alive ||
      e.isPrimary === false ||
      modifiers(e) ||
      e.metaKey ||
      e.offsetX < 0 ||
      e.offsetY < 0 ||
      e.offsetX >= frame.cols * cellWidth ||
      e.offsetY >= frame.rows * cellHeight
    )
      return
    return targets.get(index(e, frame))
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (!snapshot || e.button > 2) return
    const tracking = !options.replay && snapshot.mouseTracking && !e.shiftKey
    if (!tracking && e.button !== 0) return
    e.preventDefault()
    input.focus()
    canvas.setPointerCapture?.(e.pointerId)
    dragCommand = commandId()
    start = end = null
    const link = hit(e, snapshot)
    candidate = link ? { pointerId: e.pointerId, link } : undefined
    if (tracking) {
      const button = ['left', 'middle', 'right'][e.button] as Mouse['button']
      drag = mouse(e, snapshot, 'press', button) === false ? null : button
    } else {
      drag = 'select'
      start = end = index(e, snapshot)
    }
    paint()
  })
  canvas.addEventListener('pointermove', (e) => {
    if (!snapshot || (drag && dragCommand !== commandId())) return
    if (drag === 'select') {
      end = index(e, snapshot)
      if (start !== end) candidate = undefined
      paint()
    } else if (targets.size) hover(hit(e, snapshot))
    else if (snapshot.mouseTracking && !e.shiftKey)
      mouse(e, snapshot, 'motion', drag || 'none')
  })
  canvas.addEventListener('pointerleave', () => {
    if (targets.size) hover()
  })

  function release(e: PointerEvent) {
    // A drag only starts on a rendered frame, and frames are never cleared.
    if (!drag || !snapshot) return
    const pressed = candidate
    candidate = undefined
    if (dragCommand !== commandId()) {
      drag = null
      start = end = null
      paint()
      return
    }
    if (drag === 'select') {
      end = index(e, snapshot)
      const click = start === end
      if (click) start = null
      drag = null
      paint()
      if (
        click &&
        pressed &&
        e.type === 'pointerup' &&
        e.button === 0 &&
        pressed.pointerId === e.pointerId &&
        pressed.link === hit(e, snapshot)
      )
        pressed.link.activate()
      return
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
  doc.addEventListener?.('visibilitychange', resize)
  win.addEventListener?.('resize', resize)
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
      if (links.length) clearLinks()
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
    setLinks(next) {
      if (!alive || (!links.length && !next.length)) return
      clearLinks()
      links = next.slice(0, 64)
      paint()
    },
    setTabExit(enabled) {
      if (!alive || options.replay || tabExit === enabled) return
      tabExit = enabled
      input.ariaDescription = enabled ? hint : null
      input.ariaKeyShortcuts = enabled ? 'Control+Shift+F2' : null
      footer.ariaLive = enabled ? 'polite' : null
      arm(false)
      ring(enabled && doc.activeElement === input)
    },
    dispose() {
      alive = false
      snapshot = null
      images.clear()
      observer.disconnect()
      resolution?.removeEventListener('change', resize)
      doc.removeEventListener?.('visibilitychange', resize)
      win.removeEventListener?.('resize', resize)
      theme?.disconnect()
      root.remove()
      clearLinks()
      links = []
    },
  }
}
export default { keyEvent, fontStack, mountTerminal, createGraphicsRenderer }
