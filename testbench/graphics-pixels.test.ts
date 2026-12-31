import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import {
  decodePixels,
  composite,
} from '../dist/runtime/packages/sidecar/pixels.mjs'

// 1x1 indexed black image used to negotiate PNG support. This fixture is
// independent of either renderer and exercises a one-entry PLTE.
const black = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAMAAAAoyzS7AAAAA1BMVEUAAACnej3aAAAACklEQVR42mNgAAAAAgAB5Sfe/AAAAABJRU5ErkJggg==',
  'base64',
)

function png(
  width: number,
  height: number,
  data: number[],
  format = 6,
  interlace = 0,
  depth = 8,
  chunks: [string, number[]][] = [],
) {
  function chunk(name: string, bytes: Buffer) {
    const header = Buffer.alloc(8)
    header.writeUInt32BE(bytes.length)
    header.write(name, 4)
    const result = Buffer.concat([header, bytes, Buffer.alloc(4)])
    result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4)
    return result
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header[8] = depth
  header[9] = format
  header[12] = interlace
  return Buffer.concat([
    black.subarray(0, 8),
    chunk('IHDR', header),
    ...chunks.map(([kind, bytes]) => chunk(kind, Buffer.from(bytes))),
    chunk('IDAT', deflateSync(Buffer.from(data))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

test('direct Kitty payloads normalize RGB, RGBA and zlib to unpremultiplied RGBA', () => {
  const rgb = Buffer.from([1, 2, 3, 7, 8, 9])
  const rgba = Buffer.from([1, 2, 3, 255, 7, 8, 9, 255])
  for (const [format, bytes] of [
    [24, rgb],
    [32, rgba],
  ] as const) {
    for (const compressed of [false, true]) {
      const result = decodePixels(
        compressed ? deflateSync(bytes) : bytes,
        format,
        2,
        1,
        compressed,
      )
      assert.equal(result.width, 2)
      assert.equal(result.height, 1)
      assert.deepEqual([...result.data], [...rgba])
    }
  }
})

test('the 1-pixel indexed PNG in the startup probe, other filters and alpha decode', () => {
  assert.deepEqual([...decodePixels(black, 100).data], [0, 0, 0, 255])
  const bytes = png(
    2,
    2,
    [1, 7, 11, 43, 128, 255, 2, 3, 1, 2, 12, 100, 14, 55, 0, 0, 2, 1],
  )
  assert.deepEqual(
    [...decodePixels(bytes, 100).data],
    [7, 11, 43, 128, 6, 13, 46, 129, 19, 111, 57, 183, 6, 13, 48, 130],
  )
  assert.deepEqual(
    [...decodePixels(png(1, 1, [0, 12, 60], 4, 1), 100).data],
    [12, 12, 12, 60],
  )
  assert.deepEqual(
    [...decodePixels(png(1, 1, [3, 10, 20, 30], 2), 100).data],
    [10, 20, 30, 255],
  )
  assert.deepEqual(
    [...decodePixels(png(1, 1, [4, 127], 0), 100).data],
    [127, 127, 127, 255],
  )
})

test('refuse wrong sizes, corrupt checksums and oversized output before retaining pixels', () => {
  const broken = Buffer.from(black)
  broken[46] = broken[46]! ^ 1
  const badZ = deflateSync(Buffer.alloc(4))
  badZ[badZ.length - 1] = badZ.at(-1)! ^ 1
  for (const input of [
    broken,
    black.subarray(0, -1),
    png(0, 8, []),
    png(16384, 1024, []),
    png(1, 1, [0, 1, 2]),
    png(1, 1, [7, 1, 2, 3, 4]),
    png(1, 1, [0, 9], 3),
    png(1, 1, [0, 1, 2, 3, 4, 0]),
  ])
    assert.throws(() => decodePixels(input, 100))
  assert.throws(() => decodePixels(Buffer.alloc(4), 32, 0xffffffff, 0xffffffff))
  assert.throws(() => decodePixels(Buffer.alloc(3), 32, 1, 1))
  assert.throws(() => decodePixels(Buffer.alloc(1), 8, 1, 1))
  assert.throws(() => decodePixels(badZ, 32, 1, 1, true))
  assert.throws(() =>
    decodePixels(deflateSync(Buffer.alloc(1024 * 1024)), 32, 1, 1, true),
  )
})

test('multiple zlib chunks maintain a bounded rolling history', () => {
  const input = Buffer.alloc(512 * 256 * 4)
  for (let i = 0; i < input.length; i++) input[i] = (i * i + (i >>> 8)) & 255
  for (const level of [0, 6]) {
    const encoded = deflateSync(input, { level })
    assert.ok(encoded.length > 4096)
    assert.ok(input.equals(decodePixels(encoded, 32, 512, 256, true).data))
    assert.throws(() => decodePixels(encoded, 32, 1, 1, true))
  }
})

test('rectangles copy overlapping pixels safely and blend or replace alpha', () => {
  const target = decodePixels(
    Buffer.from([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]),
    32,
    3,
    1,
  )
  composite(target, target, 0, 0, 2, 1, 1, 0, true)
  assert.deepEqual(
    [...target.data],
    [255, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255],
  )
  const src = decodePixels(Buffer.from([0, 0, 255, 128]), 32, 1, 1)
  composite(target, src, 0, 0, 1, 1, 0, 0, false)
  assert.deepEqual([...target.data.slice(0, 4)], [127, 0, 128, 255])
  composite(target, src, 0, 0, 1, 1, 0, 0, true)
  assert.deepEqual([...target.data.slice(0, 4)], [0, 0, 255, 128])
  assert.throws(() => composite(target, src, 0, 0, 1, 1, 3, 0, false))
  assert.throws(() => composite(target, src, 0, 1, 1, 1, 0, 0, false))
})

test('indexed and low-bit-depth PNG transparency and 16-bit color keys respect sample depth', () => {
  const indexed = png(3, 1, [0, 0b00011000], 3, 0, 2, [
    ['PLTE', [1, 2, 3, 4, 5, 6, 7, 8, 9]],
    ['tRNS', [0, 128]],
  ])
  assert.deepEqual(
    [...decodePixels(indexed, 100).data],
    [1, 2, 3, 0, 4, 5, 6, 128, 7, 8, 9, 255],
  )
  const gray = png(2, 1, [0, 0b01100000], 0, 0, 2, [['tRNS', [0, 2]]])
  assert.deepEqual(
    [...decodePixels(gray, 100).data],
    [85, 85, 85, 255, 170, 170, 170, 0],
  )
  const key = [25, 8, 30, 9, 35, 10]
  const wide = png(2, 1, [0, ...key, 25, 8, 30, 9, 35, 11], 2, 0, 16, [
    ['tRNS', key],
  ])
  assert.deepEqual(
    [...decodePixels(wide, 100).data],
    [25, 30, 35, 0, 25, 30, 35, 255],
  )
  for (const bad of [
    png(1, 1, [0, 1], 3, 0, 8, [['PLTE', [0, 0, 0]]]),
    png(1, 1, [0, 0], 3, 0, 8, [
      ['tRNS', [255]],
      ['PLTE', [1, 2, 3]],
    ]),
    png(1, 1, [0, 0], 3, 0, 8, [
      ['PLTE', [1, 2, 3]],
      ['tRNS', [0, 128]],
    ]),
    png(1, 1, [0, 0], 0, 0, 8, [['PLTE', [1, 2, 3]]]),
    png(1, 1, [0, 0], 0, 0, 8, [['tRNS', [1]]]),
    png(1, 1, [0, 1, 2, 3, 4], 6, 0, 8, [['tRNS', [0, 1]]]),
    png(1, 1, [0, 0], 0, 0, 8, [['AAAA', []]]),
  ])
    assert.throws(() => decodePixels(bad, 100))
})
