import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  restoreImages,
  imageDelta,
  imageWriter,
  imageReader,
  MAX_UPLOAD,
} from '../dist/runtime/packages/protocol/images.mjs'
import type { Graphics, ImageAsset } from '../packages/protocol/src/index.ts'

const zeroes = new Map<number, string>()
let key = 0
function image(id: number, width: number, height: number): ImageAsset {
  const tiles = []
  for (let y = 0; y < height; y += 128)
    for (let x = 0; x < width; x += 128) {
      const size = Math.min(128, height - y) * Math.min(128, width - x) * 4
      if (!zeroes.has(size))
        zeroes.set(size, Buffer.alloc(size).toString('base64'))
      tiles.push({ key: ++key, rgba: zeroes.get(size)! })
    }
  return { id, width, height, tiles }
}
function scene(...images: ImageAsset[]): Graphics {
  return {
    tileSize: 128,
    images,
    placements: images.map(({ id, width, height }) => ({
      id,
      x: 0,
      y: 0,
      width,
      height,
      sx: 0,
      sy: 0,
      sw: width,
      sh: height,
      z: 0,
    })),
  }
}
const bad = /Invalid terminal graphics/
test('a full decoded budget is valid across edge tiles and very thin images', () => {
  const large = image(0xffffffff, 4096, 1024)
  assert.doesNotThrow(() => restoreImages(scene(large)))
  assert.throws(() => restoreImages(scene(large, image(2, 1, 1))), bad)
  const thin = Array.from({ length: 63 }, (_, i) => image(i + 1, 1, 4096))
  const mixed = scene(...thin, image(64, 4096, 961))
  assert.doesNotThrow(() => restoreImages(mixed))
  assert.throws(
    () => restoreImages(scene(...mixed.images, image(65, 1, 1))),
    bad,
  )
})

test('row-major odd dimensions preserve packed padding and upload each changed tile once', () => {
  const first = scene(image(1, 129, 130), image(2, 3, 1))
  assert.deepEqual(restoreImages(first), first)
  const write = imageWriter(),
    read = imageReader()
  const { prefix, body } = write.encode({
    type: 'snapshot',
    snapshot: { graphics: first },
  })
  assert.equal(prefix.split('\n').length, 6)
  const screen = JSON.parse(body).snapshot
  for (const value of prefix.trim().split('\n'))
    read.add(JSON.parse(value).tile)
  read.restore(screen)
  assert.deepEqual(screen.graphics, first)
  const delta = imageDelta(first, first)
  assert.deepEqual(restoreImages(delta, first), first)
  const swapped = structuredClone(first)
  swapped.images[0]!.tiles.reverse()
  assert.throws(() => restoreImages(swapped), bad)
})

test('pending uploads are bounded independently of snapshots in count and encoded bytes', () => {
  const count = imageReader()
  for (let n = 1; n <= 3072; n++) count.add({ key: n, rgba: 'AAAAAA==' })
  assert.throws(() => count.add({ key: 3073, rgba: 'AAAAAA==' }), bad)
  const budget = imageReader()
  const rgba = 'A'.repeat(81920)
  assert.equal(MAX_UPLOAD, 24 * 1024 * 1024)
  for (let left = MAX_UPLOAD; left > 0; left -= rgba.length)
    budget.add({ key: left, rgba: rgba.slice(0, left) })
  assert.throws(() => budget.add({ key: 1, rgba: 'AAAAAA==' }), bad)
})

test('tile keys cannot silently change content in a delta or shadow an upload', () => {
  const scene1 = scene(image(7, 2, 1))
  const tile = scene1.images[0]!.tiles[0]!
  const reader = imageReader()
  reader.restore({ graphics: scene1 })
  const other = { key: tile.key, rgba: '/wAA/wD/AP8=' }
  assert.throws(() => reader.add(other), bad)
  const changed = structuredClone(scene1)
  changed.images[0]!.tiles[0] = other
  assert.throws(() => restoreImages(changed, scene1), bad)
  const unreferenced = imageReader()
  unreferenced.add(tile)
  assert.throws(() => unreferenced.restore({ graphics: changed }), bad)
})
