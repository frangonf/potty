import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
const { keyBytes, mountTerminal } = createRequire(import.meta.url)(
  '../packages/client-core/terminal.cjs',
)
test('basic shell keys encode controls and leave text composition and app shortcuts alone', () => {
  for (const [key, expected] of [
    ['Enter', '\r'],
    ['Backspace', '\x7f'],
    ['Tab', '\t'],
    ['ArrowUp', '\x1b[A'],
    ['ArrowLeft', '\x1b[D'],
  ])
    assert.equal(keyBytes({ key }), expected)
  assert.equal(keyBytes({ key: 'c', ctrlKey: true }), '\x03')
  assert.equal(keyBytes({ key: 'd', ctrlKey: true }), '\x04')
  assert.equal(keyBytes({ key: 'c', metaKey: true }), null)
  assert.equal(keyBytes({ key: '界' }), null)
  assert.equal(keyBytes({ key: 'Enter', isComposing: true }), null)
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
  assert.deepEqual(sent.shift(), { type: 'input', text: '\r' })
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
    font: 'bold 16px ui-monospace, SFMono-Regular, Menlo, monospace',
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
