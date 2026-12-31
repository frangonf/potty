import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomBytes } from 'node:crypto'
import { PaneImages } from '../dist/runtime/apps/cli/pane-images.mjs'
import { loadWasm } from '../dist/runtime/packages/sidecar/vt.mjs'

const { createTerminal } = await loadWasm()
const frame = (cols = 18, rows = 9) => ({
  cols,
  rows,
  cursorRow: 1,
  cursorCol: 3,
  cursorVisible: true,
  isAltScreen: true,
  cells: [{ row: 0, col: 0, width: 1, text: 'X' }],
  visibleLines: [],
})
const red = [255, 0, 0, 255],
  blue = [0, 0, 255, 255]
const image = (id, pixel) => ({
  id,
  width: 1,
  height: 1,
  tiles: [{ key: id, rgba: Buffer.from(pixel).toString('base64') }],
})
const place = (id, z = 0) => ({
  id,
  z,
  x: 0,
  y: 0,
  width: 4,
  height: 3,
  sx: 0,
  sy: 0,
  sw: 1,
  sh: 1,
})
const graphics = () => ({
  tileSize: 128,
  images: [image(1, red)],
  placements: [place(1)],
})
function box(g = graphics(), cols = 4, rows = 3, col = 8, row = 2) {
  return {
    pane: { id: 'browser', snapshot: { ...frame(cols, rows), graphics: g } },
    col,
    row,
    cols,
    rows,
  }
}
function setup(t) {
  const vt = createTerminal({ cols: 18, rows: 9, scrollbackLimit: 5 })
  t.after(() => vt.dispose())
  vt.resize(18, 9, { width: 8, height: 16 })
  const run = (text) => {
    const data = Buffer.from(text)
    for (let i = 0; i < data.length; i += 83) vt.feed(data.subarray(i, i + 83))
    assert.equal(vt.readReplies().length, 0)
    return vt.snapshot()
  }
  const renderer = new PaneImages()
  const display = {
    clear: () => renderer.clear(),
    draw(frame, boxes, expectedLimit = false) {
      const prepared = renderer.prepare(frame, boxes)
      assert.equal(prepared.limited, expectedLimit)
      return prepared.paint()
    },
  }
  return { run, display }
}
const pixels = (asset, n = 0) => [
  ...Buffer.from(asset.tiles[0].rgba, 'base64').subarray(n * 4, n * 4 + 4),
]

test('reparsing the outer display preserves cropped tiles, three z bands, alpha order, text and cursor', (t) => {
  const { run, display } = setup(t)
  const wide = {
    id: 3,
    width: 129,
    height: 1,
    tiles: [
      {
        key: 3,
        rgba: Buffer.alloc(128 * 4, Buffer.from(red)).toString('base64'),
      },
      { key: 4, rgba: Buffer.from(blue).toString('base64') },
    ],
  }
  const g = {
    tileSize: 128,
    images: [image(1, blue), image(2, [255, 0, 0, 128]), wide],
    placements: [
      { ...place(2, 1), x: 2.5, y: 2.5 },
      place(1, 1),
      { ...place(3, -1), sx: 127, sw: 2, x: -1, width: 4 },
      place(1, -2147483648),
    ],
  }
  const stream = display.draw(frame(), [box(g)])
  assert.doesNotMatch(stream, /\x1b\[2J|i=[123],/)
  const s = run(stream)
  assert.deepEqual([s.cursorCol, s.cursorRow, s.cursorVisible], [3, 1, true])
  assert.equal(s.cells[0].text, 'X')
  const { images, placements } = s.graphics
  assert.equal(images.length, 3)
  assert.deepEqual(
    placements.map((p) => [p.x, p.y, p.width, p.height]),
    Array(3).fill([8, 2, 4, 3]),
  )
  assert.ok(
    placements[0].z < -1073741824 &&
      placements[1].z >= -1073741824 &&
      placements[1].z < 0 &&
      placements[2].z >= 0,
  )
  assert.deepEqual(pixels(images[0]), blue)
  assert.deepEqual(pixels(images[1]), red)
  assert.deepEqual(pixels(images[1], 8), blue)
  assert.deepEqual(pixels(images[1], 24), [0, 0, 0, 0])
  assert.deepEqual(pixels(images[2], 39 * 32 + 21), blue)
  assert.deepEqual(pixels(images[2], 40 * 32 + 19), blue)
  assert.deepEqual(pixels(images[2], 40 * 32 + 20), [128, 0, 127, 255])
})

test('reuse identical pixels but replace changed bytes even with the same tile key, and delete only owned IDs', (t) => {
  const { run, display } = setup(t)
  run('\x1b_Ga=T,q=2,i=7,C=1,f=32,s=1,v=1;/wAA/w==\x1b\\')
  const first = run(display.draw(frame(), [box()]))
  const own = first.graphics.images.find((image) => image.id !== 7).id
  const next = display.draw(frame(), [box()])
  assert.doesNotMatch(next, /\x1b_G/)
  assert.equal(run(next).graphics.images.length, 2)
  const changed = graphics()
  changed.images = [image(1, blue)]
  const withBlue = run(display.draw(frame(), [box(changed)]))
  assert.deepEqual(
    pixels(withBlue.graphics.images.find((i) => i.id !== 7)),
    blue,
  )
  const stale = box()
  stale.cols++
  const reset = display.draw(frame(), [stale])
  assert.match(reset, new RegExp('a=d,d=I,i=' + own + ',q=2'))
  assert.deepEqual(
    run(reset).graphics.images.map((i) => i.id),
    [7],
  )
  const moved = box(graphics(), 4, 3, 1, 1)
  assert.equal(
    run(display.draw(frame(), [moved])).graphics.placements.find(
      (p) => p.id !== 7,
    ).x,
    1,
  )
  assert.deepEqual(
    run(display.draw(frame(), [])).graphics.images.map((i) => i.id),
    [7],
  )
  run(display.draw(frame(), [box()]))
  assert.deepEqual(
    run(display.clear()).graphics.images.map((i) => i.id),
    [7],
  )
  assert.equal(display.clear(), '')
})

test('only direct, quiet, chunked, bounded RGBA appears in outer graphics controls', (t) => {
  const { run, display } = setup(t)
  const raw = randomBytes(32 * 48 * 4)
  // Invisible RGB does not survive compositing over a blank layer.
  for (let i = 3; i < raw.length; i += 4) raw[i] = 255
  const g = graphics()
  g.images = [
    {
      id: 1,
      width: 32,
      height: 48,
      tiles: [{ key: 1, rgba: raw.toString('base64') }],
    },
  ]
  Object.assign(g.placements[0], { sw: 32, sh: 48 })
  const stream = display.draw(frame(), [box(g)])
  const parts = Array.from(stream.matchAll(/\x1b_G([^;]+);([^;]*?)\x1b\\/g))
  assert.ok(parts.length > 1)
  assert.match(parts[0][1], /a=T,/)
  assert.match(parts[0][1], /C=1/)
  assert.match(parts[0][1], /f=32/)
  assert.doesNotMatch(parts[0][1], /t=[sft]/)
  for (const [index, [, head, payload]] of parts.entries()) {
    assert.match(head, /(^|,)q=2(,|$)/)
    assert.ok(payload.length <= 4096)
    assert.match(payload, /^[a-zA-Z0-9+/]+={0,2}$/)
    if (index) assert.match(head, /^(m=[01],q=2|q=2,m=[01])$/)
  }
  assert.deepEqual(
    Buffer.from(run(stream).graphics.images[0].tiles[0].rgba, 'base64'),
    raw,
  )
})

test('a noisy frame over the encoded byte cap sends no partial commands', (t) => {
  const { run, display } = setup(t)
  run(display.draw(frame(), [box()]))
  const g = graphics()
  g.images = [
    {
      id: 1,
      width: 1024,
      height: 1024,
      tiles: Array.from({ length: 64 }, (_, i) => ({
        key: i + 1,
        rgba: randomBytes(128 * 128 * 4).toString('base64'),
      })),
    },
  ]
  g.placements = [{ ...place(1), sw: 1024, sh: 1024, width: 128, height: 64 }]
  const output = display.draw(frame(128, 65), [box(g, 128, 64, 0, 0)], true)
  assert.doesNotMatch(output, /a=T|m=1/)
  assert.equal(run(output).graphics, undefined)
  assert.ok(run(display.draw(frame(), [box()])).graphics)
})

test('invalid input, overdraw and resident pixel limits clear stale graphics and retain the text frame', (t) => {
  const { run, display } = setup(t)
  const bad = box()
  bad.pane.snapshot.graphics.images[0].tiles[0].rgba = '\x1b]52;attack\x07'
  const repeat = graphics()
  repeat.placements = Array(512).fill({ ...place(1), width: 80, height: 24 })
  const huge = graphics()
  huge.placements = [place(1, -1), place(1, 0)]
  for (const [size, b] of [
    [frame(), bad],
    [frame(), { ...box(), col: '1;attack' }],
    [frame(80, 25), box(repeat, 80, 24, 0, 0)],
    [frame(240, 100), box(huge, 240, 99, 0, 0)],
  ]) {
    assert.ok(run(display.draw(frame(), [box()])).graphics)
    const stream = display.draw(size, [b], true)
    assert.doesNotMatch(stream, /a=T|attack/)
    const after = run(stream)
    assert.equal(after.graphics, undefined)
    assert.equal(after.cells[0].text, 'X')
  }
})
