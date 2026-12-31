import { randomInt } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import wire from '../../../packages/protocol/src/wire.ts'
import type {
  ImageAsset,
  ImagePlacement,
  Snapshot,
} from '../../../packages/protocol/src/index.ts'
import { composite } from '../../../packages/sidecar/src/pixels.ts'
import { paint } from './tty.ts'

// Use a known virtual grid. We never probe the outer TTY or feed its replies
// back into a program. Kitty fits each layer into exactly its pane's c/r box.
const cw = 8,
  ch = 16
export const cellPixels = { cellWidth: cw, cellHeight: ch }
type Box = {
  pane: { id: string; snapshot?: Snapshot }
  col: number
  row: number
  cols: number
  rows: number
}
type Layer = {
  owner: string
  col: number
  row: number
  width: number
  height: number
  data: Buffer
  z: number
}
const MAX_PIXELS = 4 * 1024 * 1024
const MAX_OUTPUT = 4 * 1024 * 1024
const bands = [-2147483647, -1, 0] as const
const limit = () => Error('Pane graphics budget exceeded')

function source({ width, height, tiles }: ImageAsset) {
  return {
    width,
    height,
    tiles: tiles.map((t) => Buffer.from(t.rgba, 'base64')),
  }
}

// Clip in destination space before allocating or decoding any pixels.
function clip(p: ImagePlacement, limitX: number, limitY: number) {
  const x = p.x * cw,
    y = p.y * ch,
    w = p.width * cw,
    h = p.height * ch
  const left = Math.max(0, Math.ceil(x - 0.5)),
    top = Math.max(0, Math.ceil(y - 0.5))
  const width = Math.min(limitX, Math.ceil(x + w - 0.5)) - left
  const height = Math.min(limitY, Math.ceil(y + h - 0.5)) - top
  return { x, y, w, h, left, top, width, height }
}

// Crops can cross partial edge tiles and start between cells after scrolling.
function blit(
  layer: Layer,
  p: ImagePlacement,
  image: ReturnType<typeof source>,
  { x, y, w, h, left, top, width, height }: ReturnType<typeof clip>,
) {
  const data = Buffer.alloc(width * height * 4)
  const columns = Math.ceil(image.width / 128)
  for (let row = 0; row < height; row++) {
    const sy = Math.min(
      image.height - 1,
      Math.floor(p.sy + ((top + row + 0.5 - y) / h) * p.sh),
    )
    for (let col = 0; col < width; col++) {
      const sx = Math.min(
        image.width - 1,
        Math.floor(p.sx + ((left + col + 0.5 - x) / w) * p.sw),
      )
      const tx = Math.floor(sx / 128)
      const tile = image.tiles[Math.floor(sy / 128) * columns + tx]!
      const stride = Math.min(128, image.width - tx * 128)
      const from = ((sy % 128) * stride + (sx % 128)) * 4
      data.writeUInt32LE(tile.readUInt32LE(from), (row * width + col) * 4)
    }
  }
  composite(
    layer,
    { width, height, data },
    0,
    0,
    width,
    height,
    left,
    top,
    false,
  )
}

function layers(frame: Snapshot, boxes: Box[]) {
  const result = new Map<number, Layer>()
  let resident = 0,
    work = 0
  if (boxes.length > 2) throw limit()
  for (const [index, { pane, col, row, cols, rows }] of boxes.entries()) {
    const screen = pane.snapshot
    // A split or resize can precede its first matching snapshot. Never paint
    // the old grid into the space now occupied by the other pane or status bar.
    if (!screen?.graphics || screen.cols !== cols || screen.rows !== rows)
      continue
    wire.validateSnapshot(screen)
    if (
      !Number.isInteger(col) ||
      !Number.isInteger(row) ||
      col < 0 ||
      row < 0 ||
      col + cols > frame.cols ||
      row + rows >= frame.rows
    )
      throw limit()
    const width = cols * cw,
      height = rows * ch
    // Count each layer once for storage, and every overlapping placement
    // separately for CPU work. Refuse an over-budget pane before rasterizing.
    const visible = screen.graphics.placements
      .toSorted((a, b) => a.z - b.z || a.id - b.id)
      .map((p) => ({
        p,
        rect: clip(p, width, height),
        band: p.z < -1073741824 ? 0 : p.z < 0 ? 1 : 2,
      }))
      .filter(({ rect }) => rect.width > 0 && rect.height > 0)
    if (!visible.length) continue
    resident += new Set(visible.map((item) => item.band)).size * width * height
    for (const { rect } of visible) work += rect.width * rect.height
    if (resident > MAX_PIXELS || work > MAX_PIXELS) throw limit()
    const images = new Map(
      screen.graphics.images.map((image) => [image.id, source(image)]),
    )
    for (const { p, rect, band } of visible) {
      const slot = index * bands.length + band
      let layer = result.get(slot)
      if (!layer) {
        layer = {
          owner: pane.id,
          col,
          row,
          width,
          height,
          z: bands[band]!,
          data: Buffer.alloc(width * height * 4),
        }
        result.set(slot, layer)
      }
      blit(layer, p, images.get(p.id)!, rect)
    }
  }
  return result
}

const remove = (id: number) => '\x1b_Ga=d,d=I,i=' + id + ',q=2\x1b\\'
function upload(id: number, layer: Layer, budget: number) {
  const { width, height, col, row, z, data } = layer
  if (budget <= 0) throw limit()
  const encoded = deflateSync(data, {
    level: 1,
    maxOutputLength: budget,
  }).toString('base64')
  let output = '\x1b[' + (row + 1) + ';' + (col + 1) + 'H'
  const first =
    'a=T,i=' +
    id +
    ',f=32,t=d,o=z,s=' +
    width +
    ',v=' +
    height +
    ',c=' +
    width / cw +
    ',r=' +
    height / ch +
    ',z=' +
    z +
    ',C=1,'
  for (let i = 0; i < encoded.length; i += 4096) {
    const more = i + 4096 < encoded.length
    output +=
      '\x1b_G' +
      (i ? '' : first) +
      'q=2,m=' +
      (more ? 1 : 0) +
      ';' +
      encoded.slice(i, i + 4096) +
      '\x1b\\'
    if (output.length > budget) throw limit()
  }
  return output
}

export class PaneImages {
  // Six consecutive high IDs per run. Child image IDs never leave the VT.
  #base = randomInt(0x40000000, 0x7ffffffa)
  #active = new Map<number, Layer>()

  clear() {
    const output = Array.from(this.#active.keys(), (slot) =>
      remove(this.#base + slot),
    ).join('')
    this.#active.clear()
    return output
  }

  #update(frame: Snapshot, boxes: Box[]) {
    try {
      const next = layers(frame, boxes)
      let output = ''
      for (const [slot, old] of this.#active) {
        const layer = next.get(slot)
        if (
          layer &&
          layer.owner === old.owner &&
          layer.col === old.col &&
          layer.row === old.row &&
          layer.width === old.width &&
          layer.height === old.height &&
          layer.data.equals(old.data)
        ) {
          next.set(slot, old)
        } else output += remove(this.#base + slot)
      }
      for (const [slot, layer] of next) {
        if (layer !== this.#active.get(slot))
          output += upload(this.#base + slot, layer, MAX_OUTPUT - output.length)
      }
      this.#active = next
      return { output, limited: false }
    } catch {
      // No partial transmission. Free the previous frame before falling back.
      return { output: this.clear(), limited: true }
    }
  }

  prepare(frame: Snapshot, boxes: Box[]) {
    const { output, limited } = this.#update(frame, boxes)
    // ED 2 also removes unrelated image placements. Erase only the text rows
    // and place the images before paint positions the cursor and prints cells.
    let erase = ''
    for (let i = 1; i <= frame.rows; i++) erase += '\x1b[' + i + ';1H\x1b[2K'
    // Let the caller set the status row after checking the whole frame.
    return {
      limited,
      paint: () => paint(frame).replace('\x1b[2J', erase + output),
    }
  }
}
