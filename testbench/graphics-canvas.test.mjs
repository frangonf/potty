import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { canvasHarness } from './canvas.mjs'
const { mountTerminal } = createRequire(import.meta.url)(
  '../dist/runtime/packages/client-core/terminal.cjs',
)
const red = { key: 1, rgba: '/wAA/w==' },
  blue = { key: 2, rgba: 'AAD//w==' }

function picture(tiles = [red], width = 1) {
  const place = {
    id: 1,
    x: 0.5,
    y: 1,
    width: 2,
    height: 1,
    sx: 0,
    sy: 0,
    sw: 1,
    sh: 1,
  }
  return {
    tileSize: 128,
    images: [{ id: 1, width, height: 1, tiles }],
    placements: [
      { ...place, z: 0, x: 3 },
      { ...place, z: -1, x: 2 },
      { ...place, z: -1073741825 },
    ],
  }
}

function fixture() {
  const { doc, calls, context } = canvasHarness()
  const assets = []
  context.createImageData = (w, h) => ({
    data: new Uint8ClampedArray(w * h * 4),
  })
  context.putImageData = ({ data }, x, y) =>
    calls.push({ op: 'upload', first: [...data.slice(0, 4)], x, y })
  context.drawImage = (canvas, ...region) => {
    assets.push(canvas)
    calls.push({ op: 'draw', region })
  }
  const view = mountTerminal(doc.createElement('container'), () => {})
  function render(graphics) {
    calls.length = 0
    view.render({
      cols: 10,
      rows: 4,
      visibleLines: [],
      cells: [
        { col: 0, row: 1, width: 1, text: 'A' },
        { col: 2, row: 1, width: 1, text: 'B', background: '#123456' },
      ],
      graphics,
    })
  }
  return { assets, calls, view, render }
}

test('cached image planes straddle explicit backgrounds and glyphs at fractional cell offsets', () => {
  const { assets, calls, view, render } = fixture()
  render(picture())
  assert.deepEqual(
    calls.map((c) => c.op),
    ['rect', 'upload', 'draw', 'rect', 'draw', 'text', 'text', 'draw'],
  )
  assert.deepEqual(calls[1].first, [255, 0, 0, 255])
  assert.deepEqual(calls[2].region, [0, 0, 1, 1, 5, 23, 20, 23])
  assert.equal(calls[3].color, '#123456')
  assert.equal(calls[4].region[4], 20)
  assert.equal(calls[7].region[4], 30)
  assert.equal(new Set(assets).size, 1)
  render(picture([{ ...red }]))
  assert.equal(calls.filter((c) => c.op === 'upload').length, 0)
  render(picture([blue]))
  assert.deepEqual(calls[1].first, [0, 0, 255, 255])
  assert.equal(new Set(assets).size, 1)
  render()
  assert.equal(assets[0].width, 0)
  render(picture())
  assert.equal(assets.at(-1).width, 1)
  view.dispose()
  assert.equal(assets.at(-1).width, 0)
})

test('an edit crossing a tile edge uploads just the changed tile and drops stale data on invalid input', () => {
  const { assets, calls, view, render } = fixture()
  const first = { key: 7, rgba: Buffer.alloc(128 * 4, 1).toString('base64') }
  render(picture([first, red], 129))
  assert.deepEqual(
    calls.filter((c) => c.op === 'upload').map((c) => c.x),
    [0, 128],
  )
  render(picture([first, blue], 129))
  assert.deepEqual(
    calls.filter((c) => c.op === 'upload').map((c) => c.x),
    [128],
  )
  render(picture([red], 4097))
  assert.equal(assets.at(-1).height, 0)
  assert.deepEqual(
    calls.map((c) => c.op),
    ['rect', 'rect', 'text', 'text'],
  )
  view.dispose()
})

test('the public renderer shares image storage across two transparent DOM planes and frees it on dispose', async () => {
  const { createGraphicsRenderer } =
    await import('../dist/runtime/packages/session/index.mjs')
  const { doc, context } = canvasHarness()
  const logs = []
  context.createImageData = (w, h) => ({
    data: new Uint8ClampedArray(w * h * 4),
  })
  context.putImageData = () => logs.push('decode')
  function canvas(label) {
    const el = doc.createElement('canvas')
    el.width = 80
    el.height = 72
    el.getContext = () => ({
      clearRect: () => logs.push(label + ' clear'),
      fillRect: () => logs.push(label + ' bg'),
      drawImage: (src, sx, sy, sw, sh, x) => logs.push(label + ' ' + x),
    })
    return el
  }
  const below = canvas('below'),
    above = canvas('above')
  assert.throws(() => createGraphicsRenderer(below, below))
  const view = createGraphicsRenderer(below, above)
  const s = {
    cols: 10,
    rows: 4,
    graphics: picture(),
    cells: [{ col: 0, row: 1, background: '#345678', text: 'M', width: 1 }],
  }
  view.render(s)
  assert.deepEqual(logs, [
    'below clear',
    'above clear',
    'decode',
    'below 4',
    'below bg',
    'below 16',
    'above 24',
  ])
  logs.length = 0
  view.render(s)
  assert.equal(logs.includes('decode'), false)
  view.dispose()
  logs.length = 0
  view.render(s)
  assert.deepEqual(logs, [])
})

test('custom surfaces release stale pixels on resize, failed allocations and view disposal', async (t) => {
  const { createGraphicsRenderer } =
    await import('../dist/runtime/packages/client-core/graphics.mjs')
  const { doc, context, calls } = canvasHarness()
  const under = doc.createElement('canvas'),
    over = doc.createElement('canvas')
  under.width = over.width = 100
  under.height = over.height = 40
  const uploads = [],
    draws = []
  context.clearRect = () => calls.push({ op: 'clear' })
  context.drawImage = (src, ...region) => draws.push({ src, region })
  context.createImageData = (w, h) => ({
    data: new Uint8ClampedArray(w * h * 4),
  })
  context.putImageData = ({ data }) => uploads.push([...data].slice(0, 4))
  assert.throws(() => createGraphicsRenderer(under, under))
  const renderer = createGraphicsRenderer(under, over)
  const frame = {
    cols: 10,
    rows: 4,
    graphics: picture(),
    cells: [{ col: 2, row: 0, width: 1, inverse: true }],
  }
  // Older embedded web views have atob, without the typed-array shortcut.
  const native = Object.getOwnPropertyDescriptor(
    Uint8Array.prototype,
    'setFromBase64',
  )
  if (native) {
    Object.defineProperty(Uint8Array.prototype, 'setFromBase64', {
      ...native,
      value: undefined,
    })
    t.after(() =>
      Object.defineProperty(Uint8Array.prototype, 'setFromBase64', native),
    )
  }
  renderer.render(frame, '#ededed')
  assert.deepEqual(uploads, [[255, 0, 0, 255]])
  assert.equal(calls.find((c) => c.op === 'rect').color, '#ededed')
  assert.deepEqual(
    draws.map((d) => d.region[4]),
    [5, 20, 30],
  )
  const first = draws[0].src
  renderer.render({ ...frame, graphics: picture([{ ...red }]) })
  assert.equal(uploads.length, 1)
  over.width = 80
  assert.throws(() => renderer.render(frame), /sizes must agree/)
  under.width = 80
  const resized = picture([{ key: 3, rgba: 'AAD//wAA//8=' }], 2)
  renderer.render({ ...frame, graphics: resized })
  assert.equal(first.width, 0)
  assert.deepEqual(uploads[1], [0, 0, 255, 255])
  const second = draws.at(-1).src
  const make = doc.createElement
  doc.createElement = () => ({ getContext: () => null })
  draws.length = 0
  renderer.render(frame)
  assert.equal(second.width, 0)
  assert.deepEqual(draws, [])
  doc.createElement = make
  renderer.render(frame)
  const restored = draws.at(-1).src
  assert.equal(restored.width, 1)
  renderer.render({ ...frame, graphics: undefined })
  assert.equal(restored.width, 0)
  renderer.render(frame)
  const last = draws.at(-1).src
  renderer.dispose()
  renderer.dispose()
  assert.equal(last.height, 0)
  const before = uploads.length
  renderer.render(frame)
  assert.equal(uploads.length, before)
})
