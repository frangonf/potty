import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deflateSync } from 'node:zlib'
import * as fc from 'fast-check'
import { composite } from '../dist/runtime/packages/sidecar/pixels.mjs'
import { loadWasm } from '../dist/runtime/packages/sidecar/vt.mjs'
import wire from '../dist/runtime/packages/protocol/wire.cjs'
import type { CreateTerminal } from '../packages/sidecar/src/types.ts'
import type { ImageAsset } from '../packages/protocol/src/index.ts'
import { generation } from './generation.ts'
import { chunks, sizes } from './stream-chunks.ts'

const factory: CreateTerminal = (await loadWasm()).createTerminal
const apc = (s: string) => '\x1b_G' + s + '\x1b\\'
const byte = fc.integer({ min: 0, max: 255 })
const color = fc.tuple(byte, byte, byte, byte)

function flatten(asset: ImageAsset) {
  const { width, height } = asset
  const result = Buffer.alloc(width * height * 4)
  // Reassemble by source coordinates, independently of the damage tracker.
  const columns = Math.ceil(width / 128)
  for (const [index, tile] of asset.tiles.entries()) {
    const x = (index % columns) * 128,
      y = Math.floor(index / columns) * 128
    const w = Math.min(128, width - x),
      h = Math.min(128, height - y)
    const bytes = Buffer.from(tile.rgba, 'base64')
    assert.equal(bytes.length, w * h * 4)
    for (let row = 0; row < h; row++)
      bytes.copy(
        result,
        ((y + row) * width + x) * 4,
        row * w * 4,
        (row + 1) * w * 4,
      )
  }
  return result
}

test('split RGB and RGBA uploads, edits and copies preserve all untouched pixels and prior snapshots', (t) => {
  const vt = factory({ cols: 40, rows: 16, scrollbackLimit: 20 })
  t.after(() => vt.dispose())
  const asset = () => {
    const snapshot = vt.snapshot()
    wire.validateSnapshot(snapshot)
    return snapshot.graphics!.images[0]!
  }
  fc.assert(
    fc.property(
      fc.constantFrom(2, 7, 127, 128, 129, 255, 257),
      fc.integer({ min: 1, max: 5 }),
      fc.constantFrom(24, 32),
      fc.boolean(),
      color,
      color,
      fc.nat(4095),
      sizes,
      (width, height, format, zipped, base, patch, n, widths) => {
        const stride = format / 8
        const texels = width * height
        const raw = Buffer.alloc(texels * stride)
        const want = Buffer.alloc(texels * 4)
        for (let pixel = 0; pixel < texels; pixel++) {
          want[pixel * 4 + 3] = 255
          for (let c = 0; c < stride; c++) {
            const value = (base[c]! + pixel * (c + 1)) & 255
            raw[pixel * stride + c] = value
            want[pixel * 4 + c] = value
          }
        }
        const payload = (zipped ? deflateSync(raw) : raw).toString('base64')
        const fragment = 4 * (1 + (n % 256))
        let stream = '\x1bc'
        for (let i = 0; i < payload.length; i += fragment) {
          const header =
            i === 0
              ? 'a=T,i=1,C=1,f=' +
                format +
                ',s=' +
                width +
                ',v=' +
                height +
                (zipped ? ',o=z' : '') +
                ','
              : ''
          stream += apc(
            header +
              'm=' +
              (i + fragment < payload.length ? 1 : 0) +
              ';' +
              payload.slice(i, i + fragment),
          )
        }
        for (const part of chunks(Buffer.from(stream), widths)) vt.feed(part)
        assert.equal(Buffer.from(vt.readReplies()).toString(), apc('i=1;OK'))
        const first = asset(),
          before = Buffer.from(want)
        assert.ok(flatten(first).equals(want))
        const x = n % width,
          y = n % height,
          dx = (x + 1) % width
        vt.feed(
          Buffer.from(
            apc(
              'a=f,i=1,r=1,s=1,v=1,x=' +
                x +
                ',y=' +
                y +
                ',X=1;' +
                Buffer.from(patch).toString('base64'),
            ) +
              apc(
                'a=c,i=1,r=1,c=1,X=' +
                  x +
                  ',Y=' +
                  y +
                  ',x=' +
                  dx +
                  ',y=' +
                  y +
                  ',w=1,h=1,C=1',
              ),
          ),
        )
        assert.equal(
          Buffer.from(vt.readReplies()).toString(),
          apc('i=1,r=1;OK') + apc('i=1;OK'),
        )
        for (const col of [x, dx]) want.set(patch, (y * width + col) * 4)
        const after = asset()
        assert.ok(flatten(after).equals(want))
        assert.ok(flatten(first).equals(before))
        for (const [index, tile] of after.tiles.entries())
          if (![x, dx].some((col) => Math.floor(col / 128) === index))
            assert.equal(tile, first.tiles[index])
      },
    ),
    generation(0x7069786c, 55),
  )
})

test('in-place rectangle copies agree with a frozen pixel source in every direction', () => {
  const length = 8 * 8 * 4
  fc.assert(
    fc.property(
      fc.uint8Array({ minLength: length, maxLength: length }),
      fc.tuple(byte, byte, byte, byte, byte, byte),
      fc.boolean(),
      (bytes, [a, b, c, d, e, f], replace) => {
        const sx = a % 8,
          sy = b % 8,
          dx = c % 8,
          dy = d % 8
        const w = 1 + (e % (8 - Math.max(sx, dx))),
          h = 1 + (f % (8 - Math.max(sy, dy)))
        const dest = { width: 8, height: 8, data: new Uint8Array(bytes) }
        const expected = { width: 8, height: 8, data: new Uint8Array(bytes) }
        composite(
          expected,
          { ...expected, data: bytes },
          sx,
          sy,
          w,
          h,
          dx,
          dy,
          replace,
        )
        composite(dest, dest, sx, sy, w, h, dx, dy, replace)
        assert.deepEqual(dest.data, expected.data)
      },
    ),
    generation(0x52474241, 160),
  )
})
