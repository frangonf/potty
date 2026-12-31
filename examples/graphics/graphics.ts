import {
  calculatorKey,
  inputKey,
  tablet,
  widgetKey,
  widgetShortcut,
  type Command,
} from './input.ts'

declare const HAS_QT: boolean
declare const HAS_EDITOR: boolean
declare const HAS_GTK: boolean
const app = document.querySelector<HTMLSelectElement>('#app')!
if (HAS_QT) app.add(new Option('Calculator · Qt Quick', 'calculator'))
if (HAS_EDITOR) app.add(new Option('Drafts · Qt Widgets', 'editor'))
if (HAS_GTK) app.add(new Option('Palette · GTK & JWM', 'palette'))
const mode = document.querySelector<HTMLSelectElement>('#resolution')!
const status = document.querySelector<HTMLElement>('#status')!
const stats = document.querySelector<HTMLElement>('#stats')!
const hint = document.querySelector<HTMLElement>('#hint')!
const intro = document.querySelector<HTMLElement>('#intro')!
const result = document.querySelector<HTMLOutputElement>('#result')!
const resources = document.querySelector<HTMLElement>('#resources')!
const canvas = document.querySelector('canvas')!
const context = canvas.getContext('2d', { alpha: false })!
const stage = document.querySelector<HTMLElement>('#stage')!
const dock = document.querySelector<HTMLElement>('#dock')!
const button = (id: string) =>
  document.querySelector<HTMLButtonElement>('#' + id)!
const start = button('start')
const stop = button('stop')
const tab = button('tab')
const back = button('return')
const fullscreen = button('fullscreen')

let worker: Worker | undefined
let timer: number | undefined
let popup: Window | null = null
let pointer: number | undefined
const pressed = new Map<string, string>()
function send(message: Command) {
  worker?.postMessage(message)
}

function showHint() {
  const calculator = app.value === 'calculator'
  const editor = app.value === 'editor'
  const palette = app.value === 'palette'
  mode.disabled = palette
  if (palette) mode.value = '800'
  resources.textContent =
    'ARM64 · 1 CPU · ' + (calculator || editor || palette ? 384 : 128) + ' MiB'
  result.setAttribute(
    'aria-label',
    palette ? 'Palette status' : editor ? 'Editor status' : 'Calculator result',
  )
  canvas.classList.toggle('calculator', calculator)
  canvas.classList.toggle('editor', editor || palette)
  if (palette) {
    hint.textContent =
      'Drag sliders or enter six hex digits. Enter saves a swatch. Click a swatch to edit it. Drag title bars and borders. Closing either window ends the session.'
    return
  }
  if (editor) {
    hint.textContent =
      'US keyboard · Ctrl+S saves in Linux until Stop · Ctrl+F finds text · Tab leaves the display'
    return
  }
  if (calculator) {
    hint.textContent =
      'Tap the keypad or type numbers, + − * / and Enter. Backspace deletes a digit. C clears. Set the display size before starting.'
    return
  }
  hint.textContent =
    app.value === 'mosaic'
      ? 'Draw with a pointer or touch. Pick a swatch, or use 1–7 for ink and 0 to erase. Move with arrows, paint with Space, clear with C.'
      : 'Drag or tap to change frequency and gain, or use the arrow keys. Press Space to pause the simulated signal.'
}
app.onchange = showHint
showHint()
mode.onchange = () => send({ type: 'resize', mode: mode.value })

function release() {
  pressed.clear()
  pointer = undefined
  send({ type: 'release' })
}
canvas.onblur = release
window.addEventListener('blur', release)
canvas.onkeydown = canvas.onkeyup = (event: KeyboardEvent) => {
  const down = event.type === 'keydown'
  const editor = app.value === 'editor'
  const palette = app.value === 'palette'
  if (
    down &&
    (editor || (palette && event.code === 'KeyA')) &&
    event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    !event.shiftKey &&
    widgetShortcut(event.code)
  ) {
    event.preventDefault()
    if (!event.repeat) send({ type: 'shortcut', code: event.code })
    return
  }
  const code = down
    ? app.value === 'calculator'
      ? calculatorKey(event.key)
      : event.code
    : pressed.get(event.code)
  if (
    !code ||
    !(editor || palette ? widgetKey(code) : inputKey(code)) ||
    (down && (event.altKey || event.metaKey || event.ctrlKey))
  )
    return
  event.preventDefault()
  if (event.repeat) return
  if (down) pressed.set(event.code, code)
  else pressed.delete(event.code)
  send({ type: 'key', code, down })
}
function point(event: PointerEvent, down?: boolean) {
  const position = tablet(
    canvas.getBoundingClientRect(),
    event.clientX,
    event.clientY,
  )
  if (position) send({ type: 'pointer', position, down })
}
canvas.onpointerdown = (event) => {
  if (pointer !== undefined || event.button !== 0 || !event.isPrimary) return
  canvas.focus({ preventScroll: true })
  pointer = event.pointerId
  canvas.setPointerCapture(pointer)
  point(event, true)
}
canvas.onpointermove = (event) => {
  if (event.pointerId === pointer) point(event)
}
canvas.onpointerup = (event) => {
  if (event.pointerId !== pointer) return
  point(event, false)
  pointer = undefined
}
canvas.onpointercancel = canvas.onlostpointercapture = (
  event: PointerEvent,
) => {
  if (event.pointerId === pointer) release()
}

function updateMode() {
  const active = !!stage.ownerDocument.fullscreenElement
  fullscreen.textContent = active ? 'Exit full screen' : 'Full screen'
  tab.disabled = active || !!canvas.hidden
}
document.addEventListener('fullscreenchange', updateMode)
fullscreen.onclick = async () => {
  try {
    if (stage.ownerDocument.fullscreenElement)
      await stage.ownerDocument.exitFullscreen()
    else await stage.requestFullscreen()
    canvas.focus()
  } catch {
    status.textContent = 'Full screen unavailable'
  }
}

// The previous document might never run its pending animation callback
// after the canvas changes tabs. Transfer any outstanding frame credit.
let pendingFrame: { owner: Window; id: number } | undefined
function scheduleFrame() {
  if (pendingFrame) pendingFrame.owner.cancelAnimationFrame(pendingFrame.id)
  const owner = popup ?? window
  const id = owner.requestAnimationFrame(() => {
    pendingFrame = undefined
    send({ type: 'next' })
  })
  pendingFrame = { owner, id }
}

// Move one trusted DOM element, retaining its listeners and the same guest.
// No untrusted HTML, URLs, cross-origin messaging or second input owner.
function reattach() {
  if (!popup) return
  release()
  popup = null
  dock.prepend(stage)
  if (pendingFrame) scheduleFrame()
  tab.textContent = 'Open in tab'
  back.hidden = true
  updateMode()
  canvas.focus()
}
back.onclick = () => {
  const child = popup
  reattach()
  child?.close()
}
tab.onclick = () => {
  if (popup) {
    back.click()
    return
  }
  const child = window.open('about:blank', '_blank')
  if (!child) {
    status.textContent = 'Allow popups to open the display'
    return
  }
  popup = child
  child.opener = null
  child.document.title = 'Potty · ' + app.selectedOptions[0]!.text
  const css = child.document.createElement('link')
  css.rel = 'stylesheet'
  css.href = new URL('/graphics.css', location.href).href
  child.document.head.append(css)
  child.document.body.className = 'detached'
  child.document.body.append(stage)
  if (pendingFrame) scheduleFrame()
  child.document.addEventListener('fullscreenchange', updateMode)
  child.addEventListener('pagehide', reattach, { once: true })
  child.addEventListener('blur', release)
  tab.textContent = 'Return to lab'
  back.hidden = false
  canvas.focus()
}

function finish(reason = 'Stopped') {
  clearTimeout(timer)
  if (pendingFrame) pendingFrame.owner.cancelAnimationFrame(pendingFrame.id)
  pendingFrame = undefined
  worker?.terminate()
  worker = undefined
  release()
  result.value = ''
  if (popup) back.click()
  if (document.fullscreenElement) void document.exitFullscreen()
  start.disabled = app.disabled = false
  mode.disabled = app.value === 'palette'
  stop.disabled = fullscreen.disabled = tab.disabled = canvas.hidden = true
  intro.hidden = false
  status.textContent = reason
  canvas.width = 480
  canvas.height = 270
  delete canvas.dataset.frames
  stats.textContent = ''
}
stop.onclick = () => {
  stop.disabled = true
  status.textContent = 'Stopping…'
  send({ type: 'stop' })
  clearTimeout(timer)
  timer = window.setTimeout(() => finish(), 1500)
}
window.addEventListener('pagehide', () => finish())

start.onclick = () => {
  if (worker) return
  const current = new Worker('./worker.mjs', { type: 'module' })
  worker = current
  start.disabled = app.disabled = mode.disabled = true
  stop.disabled = false
  status.textContent = 'Starting Linux…'
  const fixed = ['calculator', 'editor', 'palette'].includes(app.value)
  timer = window.setTimeout(
    () => finish('Startup timed out'),
    fixed ? 90000 : 30000,
  )
  let frames = 0
  let previous = 0
  const intervals: number[] = []
  current.onmessage = ({ data }) => {
    if (current !== worker) return
    if (data.type === 'closed') {
      finish(data.reason)
      return
    }
    if (stop.disabled) return
    if (data.result !== undefined) result.value = data.result
    const { width, height, data: pixels } = data.frame
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    context.putImageData(new ImageData(pixels, width, height), 0, 0)
    if (!frames) {
      clearTimeout(timer)
      canvas.hidden = tab.disabled = false
      mode.disabled = fixed
      fullscreen.disabled = !document.fullscreenEnabled
      intro.hidden = true
      status.textContent = 'Running'
      canvas.focus()
    }
    canvas.dataset.frames = String(++frames)
    const now = performance.now()
    if (previous) intervals.push(now - previous)
    if (intervals.length > 60) intervals.shift()
    previous = now
    const p95 = intervals.toSorted((a, b) => a - b)[
      Math.ceil(intervals.length * 0.95) - 1
    ]
    stats.textContent =
      width +
      ' × ' +
      height +
      ' · ' +
      frames +
      (frames === 1 ? ' frame' : ' frames') +
      (p95 && app.value === 'scope' ? ' · p95 ' + Math.round(p95) + ' ms' : '')
    scheduleFrame()
  }
  current.onerror = () => {
    if (current === worker) finish('Worker failed')
  }
  send({ type: 'start', app: app.value, mode: mode.value })
}
