import { canvasHarness } from './canvas.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
const { keyEvent, mountTerminal } = createRequire(import.meta.url)(
  '../dist/runtime/packages/client-core/terminal.cjs',
)
test('physical keys preserve modifiers and skip composition and host shortcuts', () => {
  assert.deepEqual(keyEvent({ key: 'c', code: 'KeyC', ctrlKey: true }), {
    type: 'key',
    code: 'KeyC',
    mods: 2,
    action: 'press',
  })
  assert.equal(keyEvent({ key: 'c', code: 'KeyC', metaKey: true }), null)
  assert.equal(keyEvent({ key: 'Enter', isComposing: true }), null)
  assert.equal(keyEvent({ key: 'ArrowUp', repeat: true }).action, 'repeat')
})

test('mounted input, click focus, resize, drawing, accessible text, and cleanup follow the client contract', () => {
  const nodes = [],
    draws = [],
    observers = [],
    sent = []
  const context = {
    measureText: () => ({ width: 10 }),
    setTransform() {},
    fillRect() {},
    strokeRect() {},
    fillText(text, x, y) {
      draws.push({ text, x, y, font: this.font, color: this.fillStyle })
    },
  }
  const doc = {
    defaultView: {
      devicePixelRatio: 2,
      ResizeObserver: class {
        constructor(callback) {
          this.callback = callback
          observers.push(this)
        }
        observe() {}
        disconnect() {
          this.disconnected = true
        }
      },
    },
    createElement(tag) {
      const node = {
        tag,
        ownerDocument: doc,
        style: {},
        attributes: {},
        listeners: {},
        children: [],
        clientWidth: 100,
        clientHeight: 92,
        setAttribute(k, v) {
          this.attributes[k] = v
        },
        append(...children) {
          this.children.push(...children)
        },
        replaceChildren(...children) {
          this.children = children
        },
        addEventListener(type, callback) {
          this.listeners[type] = callback
        },
        getContext: () => context,
        focus() {
          doc.activeElement = this
        },
        remove() {
          this.removed = true
        },
      }
      nodes.push(node)
      return node
    },
  }
  const container = doc.createElement('container')
  const terminal = mountTerminal(container, (m) => sent.push(m))
  const input = nodes.find((n) => n.tag === 'textarea')
  terminal.resize()
  assert.deepEqual(sent.shift(), { type: 'resize', cols: 10, rows: 4 })
  let prevented = false,
    stopped = false
  input.listeners.keydown({
    key: 'Enter',
    preventDefault() {
      prevented = true
    },
    stopPropagation() {
      stopped = true
    },
  })
  assert.equal(prevented && stopped, true)
  assert.deepEqual(sent.shift(), {
    type: 'key',
    code: 'Enter',
    mods: 0,
    action: 'press',
  })
  input.value = 'café 界'
  input.listeners.input({ isComposing: false })
  assert.deepEqual(sent.shift(), { type: 'input', text: 'café 界' })
  assert.equal(input.value, '')
  input.listeners.input({ isComposing: true })
  assert.equal(sent.length, 0)
  const area = nodes.find((n) => n.children.includes(input))
  let clickPrevented = false
  doc.activeElement = container
  area.listeners.mousedown({
    button: 0,
    preventDefault() {
      clickPrevented = true
    },
  })
  // A canvas click otherwise performs the browser's default focus transfer.
  if (!clickPrevented) doc.activeElement = container
  assert.equal(
    doc.activeElement === input,
    true,
    'a primary click must keep terminal input focused',
  )
  assert.equal(clickPrevented, true)
  for (const button of [1, 2]) {
    let prevented = false
    doc.activeElement = container
    area.listeners.mousedown({
      button,
      preventDefault() {
        prevented = true
      },
    })
    assert.equal(
      prevented,
      false,
      'secondary clicks must keep their native behavior',
    )
    assert.equal(doc.activeElement === container, true)
  }
  terminal.focus()
  assert.equal(doc.activeElement, input)
  terminal.render({
    cols: 10,
    rows: 4,
    cursorVisible: false,
    visibleLines: [{ text: 'café 界' }],
    cells: [
      {
        row: 1,
        col: 2,
        text: '界',
        width: 2,
        bold: true,
        foreground: '#00ff00',
      },
    ],
  })
  assert.deepEqual(draws.at(-1), {
    text: '界',
    x: 20,
    y: 41,
    font: 'bold 16px "Symbols Nerd Font Mono", "Symbols Nerd Font", ui-monospace, SFMono-Regular, Menlo, monospace',
    color: '#00ff00',
  })
  assert.equal(nodes.find((n) => n.tag === 'pre').textContent, 'café 界')
  assert.equal(
    nodes.find((n) => n.tag === 'canvas').attributes['aria-hidden'],
    'true',
  )
  terminal.dispose()
  assert.equal(observers[0].disconnected, true)
  assert.equal(container.children[0].removed, true)
})

const { fontStack } = createRequire(import.meta.url)(
  '../dist/runtime/packages/client-core/terminal.cjs',
)

test('the font stack puts the chosen family first and always falls back to Nerd Font symbols', () => {
  const stack = fontStack('FiraCode Nerd Font Mono')
  assert.equal(
    stack,
    '"FiraCode Nerd Font Mono", "Symbols Nerd Font Mono", "Symbols Nerd Font", ui-monospace, SFMono-Regular, Menlo, monospace',
  )
  // Obsidian's --font-monospace is already a CSS list with quotes and generics.
  assert.equal(
    fontStack(`'JetBrains Mono', "Fira Code", monospace`),
    `'JetBrains Mono', "Fira Code", monospace, "Symbols Nerd Font Mono", "Symbols Nerd Font", ui-monospace, SFMono-Regular, Menlo, monospace`,
  )
  assert.equal(
    fontStack(''),
    '"Symbols Nerd Font Mono", "Symbols Nerd Font", ui-monospace, SFMono-Regular, Menlo, monospace',
  )
  for (const unsafe of ['Fira; color: red', 'a{b}', 'x\ny', 'a<b>', 'a\\b', 7])
    assert.equal(fontStack(unsafe), fontStack(''), String(unsafe))
})

const nerdSnapshot = {
  cols: 10,
  rows: 4,
  cursorRow: 0,
  cursorCol: 0,
  cursorVisible: false,
  isAltScreen: false,
  visibleLines: [{ row: 0, text: ' x' }],
  cells: [
    {
      row: 0,
      col: 0,
      text: '',
      width: 1,
      foreground: '#ff0000',
      background: '#000001',
    },
    { row: 0, col: 1, text: ' ', width: 1, background: '#000002' },
    { row: 0, col: 2, text: 'x', width: 1 },
  ],
}

test('cells draw with the configured font stack, and every background is painted before any glyph', () => {
  const h = canvasHarness()
  const terminal = mountTerminal(
    h.doc.createElement('container'),
    (m) => h.sent.push(m),
    {
      fontFamily: 'FiraCode Nerd Font Mono',
    },
  )
  h.calls.length = 0
  terminal.render(nerdSnapshot)
  const texts = h.calls.filter((c) => c.op === 'text')
  assert.equal(texts[0].text, '')
  assert.match(
    texts[0].font,
    /^16px "FiraCode Nerd Font Mono", "Symbols Nerd Font Mono"/,
  )
  // A wide icon overflowing into the next cell must not be covered by that cell's background.
  const lastRect = h.calls.findLastIndex((c) => c.op === 'rect')
  const firstText = h.calls.findIndex((c) => c.op === 'text')
  assert.ok(lastRect < firstText, 'backgrounds must all precede glyphs')
  assert.ok(
    h.doc.fonts.loads.some(
      (l) => l.font.includes('FiraCode Nerd Font Mono') && l.text.includes(''),
    ),
  )
})

test('changing the font applies live, remeasures cells, and resizes the session when the grid changes', () => {
  const h = canvasHarness((font) => (font.includes('Wide') ? 20 : 10))
  const terminal = mountTerminal(h.doc.createElement('container'), (m) =>
    h.sent.push(m),
  )
  terminal.resize()
  assert.deepEqual(h.sent.pop(), { type: 'resize', cols: 10, rows: 4 })
  terminal.render(nerdSnapshot)
  h.calls.length = 0
  terminal.setFont('Wide Nerd Font')
  assert.deepEqual(h.sent.pop(), { type: 'resize', cols: 5, rows: 4 })
  const text = h.calls.find((c) => c.op === 'text')
  assert.match(text.font, /^16px "Wide Nerd Font"/)
  assert.equal(h.calls.find((c) => c.op === 'text' && c.text === 'x').x, 40)
})

test('hidden and detached panels preserve the last real PTY dimensions', () => {
  const h = canvasHarness()
  const container = h.doc.createElement('container')
  const screen = mountTerminal(container, (m) => h.sent.push(m))
  const area = container.children[0].children[1]
  screen.resize()
  for (const [width, height] of [
    [0, 92],
    [100, 0],
    [0, 0],
    [100, 92],
  ]) {
    area.clientWidth = width
    area.clientHeight = height
    screen.resize()
  }
  area.clientWidth = 120
  area.isConnected = false
  screen.resize()
  assert.deepEqual(h.sent, [{ type: 'resize', cols: 10, rows: 4 }])
  area.isConnected = true
  screen.resize()
  assert.deepEqual(h.sent.at(-1), { type: 'resize', cols: 12, rows: 4 })
  screen.dispose()
})

test('a grid measured before attach is retried once the session accepts sends', async () => {
  const h = canvasHarness()
  let attached = false
  const screen = mountTerminal(h.doc.createElement('container'), (m) => {
    if (!attached) return false
    h.sent.push(m)
    return true
  })
  await Promise.resolve()
  attached = true
  screen.resize()
  screen.resize()
  assert.deepEqual(h.sent, [{ type: 'resize', cols: 10, rows: 4 }])
  screen.dispose()
})

test('accessible output masks concealed wide cells while preserving adjacent text', () => {
  const h = canvasHarness()
  const container = h.doc.createElement('container')
  const screen = mountTerminal(container, () => {})
  screen.render({
    ...nerdSnapshot,
    visibleLines: [{ row: 0, text: 'A界B' }],
    cells: [
      { row: 0, col: 0, text: 'A', width: 1 },
      { row: 0, col: 1, text: '界', width: 2, invisible: true },
      { row: 0, col: 2, text: '', width: 0 },
      { row: 0, col: 3, text: 'B', width: 1 },
    ],
  })
  const accessible = container.children[0].children[1].children.find(
    (n) => n.tag === 'pre',
  )
  assert.equal(accessible.textContent, 'A  B')
  screen.dispose()
})

test('mouse tracking, paste, composition, scroll and selection share one terminal', async () => {
  const h = canvasHarness()
  const container = h.doc.createElement('div')
  const screen = mountTerminal(container, (m) => h.sent.push(m))
  const area = container.children[0].children[1]
  const [canvas, input] = area.children
  const event = {
    preventDefault() {},
    stopPropagation() {},
    button: 0,
    offsetX: 0,
    offsetY: 3,
  }
  input.listeners.paste({ ...event, clipboardData: { getData: () => 'α\nβ' } })
  assert.deepEqual(h.sent.pop(), { type: 'paste', text: 'α\nβ' })
  input.value = '漢'
  input.listeners.input({ isComposing: true })
  input.listeners.compositionend()
  input.listeners.input({ isComposing: false })
  assert.deepEqual(h.sent.pop(), { type: 'input', text: '漢' })
  assert.equal(h.sent.length, 0)
  const frame = {
    cols: 10,
    rows: 4,
    visibleLines: [{ row: 0, text: '界x!' }],
    cells: [
      { col: 0, row: 0, width: 2, text: '界' },
      { col: 2, row: 0, width: 1, text: 'x' },
      { col: 3, row: 0, width: 1, text: '!', invisible: true },
    ],
  }
  screen.render({ ...frame, mouseTracking: true })
  canvas.listeners.pointerdown(event)
  assert.equal(h.sent.pop().type, 'mouse')
  canvas.listeners.pointerup(event)
  assert.equal(h.sent.pop().action, 'release')
  screen.render(frame)
  canvas.listeners.pointerdown(event)
  canvas.listeners.pointermove({ ...event, offsetX: 36 })
  canvas.listeners.pointerup({ ...event, offsetX: 36 })
  assert.equal(screen.selection(), '界x')
  canvas.listeners.wheel({ ...event, deltaY: -10 })
  assert.equal(h.sent.pop().delta, -3)
  screen.dispose()
})

test('reject malformed semantic input at the protocol boundary', () => {
  const { validateRequest } = createRequire(import.meta.url)(
    '../dist/runtime/packages/protocol/wire.cjs',
  )
  for (const m of [
    { type: 'key', code: 'constructor', action: 'press', mods: 0 },
    { type: 'mouse', x: -1, y: 0, button: 'up', action: 'press', mods: 0 },
    { type: 'scroll', delta: 101 },
    { type: 'focus', focused: 1 },
    { type: 'paste', text: '界'.repeat(6000) },
    { type: 'toString' },
  ])
    assert.throws(() => validateRequest(m))
})
