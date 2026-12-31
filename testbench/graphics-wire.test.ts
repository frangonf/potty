import assert from 'node:assert/strict'
import { test } from 'node:test'
import { settled } from './settled.ts'
import { EventEmitter } from 'node:events'
import { Writable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import wire from '../dist/runtime/packages/protocol/wire.cjs'
import {
  imageDelta,
  restoreImages,
} from '../dist/runtime/packages/protocol/images.mjs'
import { createOutput } from '../dist/runtime/packages/sidecar/output.mjs'
import {
  encodeFrame,
  decodeFrame,
  deliver,
} from '../dist/runtime/apps/web/frames.mjs'
import type { Graphics, Snapshot } from '../packages/protocol/src/index.ts'

const red = '/wAA/w==',
  blue = 'AAD//w=='
const scene: Graphics = {
  tileSize: 128,
  images: [{ id: 2, width: 1, height: 1, tiles: [{ key: 7, rgba: red }] }],
  placements: [
    {
      id: 2,
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      sx: 0,
      sy: 0,
      sw: 1,
      sh: 1,
      z: -1,
    },
  ],
}
function frame(sequence: number, graphics: Graphics | undefined = scene) {
  const snapshot: Snapshot = {
    cols: 4,
    rows: 2,
    cells: [],
    visibleLines: [
      { row: 0, text: '' },
      { row: 1, text: '' },
    ],
    cursorCol: 0,
    cursorRow: 0,
    cursorVisible: false,
    isAltScreen: false,
    graphics,
  }
  return { type: 'snapshot' as const, sessionId: 'a', sequence, snapshot }
}

test('validate decoded asset dimensions, references, quotas, payloads and numeric geometry', () => {
  wire.validateSnapshot(frame(1).snapshot)
  const image = scene.images[0]!,
    place = scene.placements[0]!
  for (const patch of [
    { tileSize: 16 },
    { images: null },
    { images: [] },
    { placements: [] },
    { images: [image, image] },
    { images: Array(65).fill(image) },
    { placements: Array(2049).fill(place) },
    ...[
      { id: 0 },
      { width: 0 },
      { height: 4097 },
      { tiles: [] },
      { tiles: [null] },
      { tiles: [{ key: 1, rgba: 'ww==' }] },
      { tiles: [{ key: 1, rgba: '!!AAAA==' }] },
      { tiles: [{ key: -1, rgba: red }] },
    ].map((props) => ({ images: [{ ...image, ...props }] })),
    ...[
      { id: 45 },
      { x: NaN },
      { y: Infinity },
      { width: 0 },
      { sh: -1 },
      { sy: 1 },
      { z: 2 ** 31 },
    ].map((props) => ({ placements: [{ ...place, ...props }] })),
  ])
    assert.throws(() =>
      wire.validateSnapshot({
        ...frame(1).snapshot,
        graphics: { ...scene, ...patch },
      }),
    )
})

test('asset transfer sends immutable tiles once, drops unused tiles and fails closed on a missed base', () => {
  const write = wire.imageWriter()
  const read = wire.imageReader()
  const lines = (n: number) => {
    const { prefix, body } = write.encode(frame(n))
    return (prefix + body)
      .trim()
      .split('\n')
      .map((s: string) => JSON.parse(s))
  }
  const [tile, first] = lines(1)
  assert.equal(tile.type, 'pixels')
  assert.equal(tile.tile.rgba, red)
  read.add(tile.tile)
  read.restore(first.snapshot)
  assert.deepEqual(first, frame(1))
  const second = lines(2)
  assert.equal(second.length, 1)
  assert.ok(!JSON.stringify(second).includes(red))
  assert.throws(() => wire.imageReader().restore(second[0].snapshot))
  read.restore(second[0].snapshot)
  assert.equal(
    first.snapshot.graphics!.images[0]!.tiles[0],
    second[0].snapshot.graphics.images[0].tiles[0],
  )
  assert.ok(Object.isFrozen(second[0].snapshot.graphics.images[0].tiles[0]))
  read.restore({})
  assert.throws(() => read.restore(lines(3)[0].snapshot))
  write.clear()
  assert.equal(lines(4).length, 2)
  const bad = wire.imageReader()
  assert.throws(() => bad.add({ key: 5, rgba: 'AA' }))
  bad.add(tile.tile)
  assert.throws(() => bad.add(tile.tile))
  assert.throws(() => bad.restore({}))
})

test('web rows and worker messages reuse a known tile only with the matching base', () => {
  const f1 = frame(5),
    f2 = frame(6)
  const delta = imageDelta(scene, scene)
  assert.ok(!JSON.stringify(delta).includes(red))
  assert.deepEqual(restoreImages(delta, scene), scene)
  assert.throws(() => restoreImages(delta))
  const patch = encodeFrame(f1, f2)
  assert.equal(patch.type, 'rows')
  assert.ok(!JSON.stringify(patch).includes(red))
  const rebuilt = decodeFrame(f1, patch)
  assert.deepEqual(rebuilt, f2)
  const exposed = deliver(rebuilt)
  exposed.snapshot.graphics.placements[0].width = 4
  exposed.snapshot.graphics.images[0].tiles.length = 0
  assert.deepEqual(rebuilt, f2)
  assert.throws(() => decodeFrame(frame(3), patch))
})

test('backpressure coalesces snapshots before computing asset deltas, including final exit', async () => {
  const writes: string[] = []
  const drain: (() => void)[] = []
  const stream = new Writable({
    highWaterMark: 1,
    write(chunk, _, cb) {
      writes.push(chunk.toString())
      drain.push(cb)
    },
  })
  const output = createOutput(stream)
  output.snapshot(frame(1))
  const different = structuredClone(scene)
  different.images[0]!.tiles = [{ key: 8, rgba: blue }]
  output.snapshot(frame(2, different))
  output.snapshot(frame(3, different))
  const done = output.finish({ type: 'exit' })
  drain.shift()!()
  await setImmediate()
  drain.shift()!()
  await settled(done)
  assert.equal(writes.length, 3)
  assert.ok(writes[1]!.includes(blue))
  assert.ok(!writes[1]!.includes(red))
  assert.ok(writes[1]!.includes('"sequence":3'))
  assert.match(writes[2]!, /exit/)
  drain.shift()!()
  stream.destroy()
})

test('a queued upload grants only its own byte count until drain and clear invalidates its base', () => {
  let destroyed = false
  const lines: string[] = []
  const socket = Object.assign(new EventEmitter(), {
    writableLength: 0,
    write(value: string) {
      lines.push(value)
      return false
    },
    destroy() {
      destroyed = true
    },
  })
  const stream = createOutput(socket)
  stream.snapshot(frame(1))
  const upload = lines[0]!.indexOf('\n') + 1
  assert.ok(upload > 0)
  const notice = { type: 'notice', message: 'a' }
  socket.writableLength =
    wire.MAX_FRAME_BYTES +
    wire.MAX_REQUEST_BYTES -
    Buffer.byteLength(JSON.stringify(notice) + '\n') +
    upload
  assert.ok(stream.send(notice))
  assert.ok(stream.send(notice))
  assert.equal(destroyed, false)
  stream.clear()
  socket.writableLength = 0
  stream.snapshot(frame(2))
  socket.emit('drain')
  assert.ok(lines.at(-1)!.includes(red))
  socket.emit('drain')
  socket.writableLength = wire.MAX_FRAME_BYTES + wire.MAX_REQUEST_BYTES
  assert.equal(stream.send(notice), false)
  assert.ok(destroyed)
})

test('asset collection is separate per reader, rejects foreign keys and resists listener mutation', () => {
  const bad = /Invalid terminal graphics/
  const image = scene.images[0]!,
    place = scene.placements[0]!
  const tile = image.tiles[0]!
  const delta = imageDelta(scene, scene)
  const keys = [
    null,
    [],
    Object.assign([], { ...tile }),
    { ...tile, extra: true },
    { ...tile, key: 1.5 },
    { ...tile, rgba: [red] },
    { ...tile, rgba: 'AAD//w=!' },
    { ...tile, rgba: '!AD//w==' },
    { ...tile, rgba: 'AAAA====' },
    { ...tile, rgba: 'AAAA'.repeat(21847) },
  ]
  for (const key of keys) assert.throws(() => wire.imageReader().add(key), bad)
  const read = wire.imageReader()
  read.add({ ...tile, key: 8 })
  assert.throws(() => read.restore({ graphics: scene }), bad)
  const reader = wire.imageReader(),
    one = structuredClone(scene)
  reader.restore({ graphics: one })
  one.images[0]!.tiles.length = 0
  const second = { graphics: structuredClone(delta) }
  reader.restore(second)
  assert.deepEqual(second.graphics, scene)
  assert.throws(
    () =>
      reader.restore({
        graphics: imageDelta({
          ...scene,
          images: [{ ...image, tiles: [{ ...tile, key: 6, rgba: '' }] }],
        }),
      }),
    bad,
  )
  const writer = wire.imageWriter()
  assert.throws(
    () =>
      writer.encode(frame(1, { ...scene, placements: [{ ...place, z: 1.5 }] })),
    bad,
  )
  assert.ok(writer.encode(frame(2)).prefix)
  assert.equal(writer.encode({ type: 'notice' }).prefix, '')
  assert.equal(writer.encode(frame(3)).prefix, '')
  assert.equal(writer.encode({ type: 'snapshot', snapshot: {} }).prefix, '')
  assert.ok(writer.encode(frame(5)).prefix)
  assert.deepEqual(imageDelta(scene), scene)
  const blueScene = structuredClone(scene)
  blueScene.images[0]!.tiles = [{ key: 8, rgba: blue }]
  assert.deepEqual(imageDelta(blueScene, scene), blueScene)
})

test('image and placement limits are inclusive and nonfinite or dangling geometry fails before painting', () => {
  const bad = /Invalid terminal graphics/
  const image = scene.images[0]!,
    place = scene.placements[0]!
  const extra = {
    ...image,
    id: 3,
    tiles: [{ key: Number.MAX_SAFE_INTEGER, rgba: blue }],
  }
  assert.doesNotThrow(() => restoreImages({ ...scene, images: [image, extra] }))
  for (const fields of [
    { id: 2 },
    { id: 0 },
    { id: 4294967296 },
    { id: 4.5 },
    { width: 0 },
    { height: -1 },
    { tiles: image.tiles },
  ]) {
    assert.throws(
      () =>
        restoreImages({ ...scene, images: [image, { ...extra, ...fields }] }),
      bad,
    )
  }
  for (const fields of [
    { sx: -1 },
    { sy: -0.5 },
    { sw: 0 },
    { sh: 0 },
    { width: 0 },
    { height: 0 },
    { z: -2147483649 },
    { z: 2 ** 31 },
    { z: 0.1 },
    { sx: 1e-4 },
    { sy: 0.001 },
    { x: -65537 },
    { y: Infinity },
    { width: 65537 },
    { height: Infinity },
  ]) {
    assert.throws(
      () => restoreImages({ ...scene, placements: [{ ...place, ...fields }] }),
      bad,
    )
  }
  for (const z of [-2147483648, 2147483647]) {
    const edge = {
      ...place,
      sx: 0,
      sw: 1 + 1e-6,
      sy: 0,
      sh: 1 + 1e-6,
      width: 65536,
      height: 65536,
      x: -65536,
      y: 65536,
      z,
    }
    assert.doesNotThrow(() =>
      restoreImages({ ...scene, placements: Array(2048).fill(edge) }),
    )
  }
  for (const value of [null, undefined]) {
    assert.throws(() => restoreImages({ ...scene, images: [value] }), bad)
    assert.throws(() => restoreImages({ ...scene, placements: [value] }), bad)
    assert.throws(
      () => restoreImages({ ...scene, images: [{ ...image, tiles: [value] }] }),
      bad,
    )
  }
  assert.throws(
    () =>
      restoreImages({
        ...scene,
        images: [{ ...image, tiles: [{ key: 1, rgba: 'AAAAAAA=' }] }],
      }),
    bad,
  )
})
