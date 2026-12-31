import assert from 'node:assert/strict'
import { test } from 'node:test'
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
  await done
  assert.equal(writes.length, 3)
  assert.ok(writes[1]!.includes(blue))
  assert.ok(!writes[1]!.includes(red))
  assert.ok(writes[1]!.includes('"sequence":3'))
  assert.match(writes[2]!, /exit/)
  drain.shift()!()
  stream.destroy()
})
