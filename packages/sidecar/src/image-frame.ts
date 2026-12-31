import type {
  HeadlessTerminal,
  Screen,
  TextColor,
} from '@gkoreli/ghostty-vt-js/headless'
import type { ImageAsset, ImagePlacement, ImageTile } from '@potty/protocol'
import type { Pixels } from './pixels.ts'

// The JS wrapper exposes borrowed grid refs only. Use the pinned vt-1.1.0
// tracked-ref ABI here so Ghostty itself moves anchors through scrollback,
// reflow and history eviction. Neither pointers nor handles leave the worker.
export class GridAnchors {
  #term: HeadlessTerminal
  #scratch = 0
  constructor(term: HeadlessTerminal) {
    this.#term = term
  }

  get #address() {
    const api = this.#term.vt._ghostty.exports
    this.#scratch ||= api.ghostty_wasm_alloc(40)
    if (!this.#scratch) throw Error('Missing grid storage')
    return Math.ceil(this.#scratch / 8) * 8
  }

  cursor() {
    const vt = this.#term.vt,
      api = vt._ghostty.exports,
      p = this.#address
    // GhosttyTerminalData CURSOR_X/Y are u16, also when the cursor is hidden.
    if (
      api.ghostty_terminal_get(vt.handle, 3, p) ||
      api.ghostty_terminal_get(vt.handle, 4, p + 2)
    )
      throw Error('Missing cursor')
    const view = new DataView(api.memory.buffer, p, 4)
    return { x: view.getUint16(0, true), y: view.getUint16(2, true) }
  }

  pin() {
    const { x, y } = this.cursor()
    const vt = this.#term.vt,
      api = vt._ghostty.exports,
      p = this.#address
    // GhosttyPoint: tag at 0, coordinate union at 8. Tag 0 is ACTIVE.
    const view = new DataView(api.memory.buffer, p, 24)
    view.setUint32(0, 0, true)
    view.setUint16(8, x, true)
    view.setUint32(12, y, true)
    if (api.ghostty_terminal_grid_ref_track(vt.handle, p, p + 24))
      throw Error('Cannot track image')
    // An allocation in the call above can replace the memory buffer.
    return new DataView(api.memory.buffer).getUint32(p + 24, true)
  }

  point(ref: number, top: number) {
    const api = this.#term.vt._ghostty.exports,
      p = this.#address
    // SCREEN (2) also finds images whose top-left is above the viewport.
    if (api.ghostty_tracked_grid_ref_point(ref, 2, p)) return
    const view = new DataView(api.memory.buffer, p, 8)
    return { x: view.getUint16(0, true), y: view.getUint32(4, true) - top }
  }

  drop(ref: number) {
    if (ref) this.#term.vt._ghostty.exports.ghostty_tracked_grid_ref_free(ref)
  }
  dispose() {
    if (this.#scratch)
      this.#term.vt._ghostty.exports.ghostty_wasm_free(this.#scratch, 40)
    this.#scratch = 0
  }
}

function base64(bytes: Uint8Array) {
  const native = bytes as Uint8Array & { toBase64?(): string }
  if (native.toBase64) return native.toBase64()
  let text = ''
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(text)
}

export const TILE_SIZE = 128
export class ImageFrame {
  readonly pixels: Pixels
  gap = 0
  #tiles: (ImageTile | undefined)[] = []
  constructor(pixels: Pixels) {
    this.pixels = pixels
  }

  damage(x: number, y: number, width: number, height: number) {
    const cols = Math.ceil(this.pixels.width / TILE_SIZE)
    for (
      let row = Math.floor(y / TILE_SIZE);
      row < Math.ceil((y + height) / TILE_SIZE);
      row++
    )
      for (
        let col = Math.floor(x / TILE_SIZE);
        col < Math.ceil((x + width) / TILE_SIZE);
        col++
      )
        this.#tiles[row * cols + col] = undefined
  }

  // Never mutate tiles already published in a snapshot. Only copy pixels
  // touched since the previous read, including for partial animation edits.
  asset(id: number, nextKey: () => number): ImageAsset {
    const { width, height, data } = this.pixels
    const tiles: ImageTile[] = []
    for (let y = 0; y < height; y += TILE_SIZE) {
      for (let x = 0; x < width; x += TILE_SIZE) {
        const index = tiles.length
        let tile = this.#tiles[index]
        if (!tile) {
          const w = Math.min(TILE_SIZE, width - x),
            h = Math.min(TILE_SIZE, height - y)
          const block = new Uint8Array(w * h * 4)
          for (let row = 0; row < h; row++) {
            const start = ((y + row) * width + x) * 4
            block.set(data.subarray(start, start + w * 4), row * w * 4)
          }
          tile = Object.freeze({ key: nextKey(), rgba: base64(block) })
          this.#tiles[index] = tile
        }
        tiles.push(tile)
      }
    }
    return { id, width, height, tiles }
  }
}

// Ordered combining-codepoint ranges from the Terminal Graphics Protocol
// row/column table (kitty gen/rowcolumn-diacritics.txt at a79dd399).
const marks = new Map<number, number>()
for (const [start, end] of [
  [0x305, 0x305],
  [0x30d, 0x30e],
  [0x310, 0x310],
  [0x312, 0x312],
  [0x33d, 0x33f],
  [0x346, 0x346],
  [0x34a, 0x34c],
  [0x350, 0x352],
  [0x357, 0x357],
  [0x35b, 0x35b],
  [0x363, 0x36f],
  [0x483, 0x487],
  [0x592, 0x595],
  [0x597, 0x599],
  [0x59c, 0x5a1],
  [0x5a8, 0x5a9],
  [0x5ab, 0x5ac],
  [0x5af, 0x5af],
  [0x5c4, 0x5c4],
  [0x610, 0x617],
  [0x657, 0x65b],
  [0x65d, 0x65e],
  [0x6d6, 0x6dc],
  [0x6df, 0x6e2],
  [0x6e4, 0x6e4],
  [0x6e7, 0x6e8],
  [0x6eb, 0x6ec],
  [0x730, 0x730],
  [0x732, 0x733],
  [0x735, 0x736],
  [0x73a, 0x73a],
  [0x73d, 0x73d],
  [0x73f, 0x741],
  [0x743, 0x743],
  [0x745, 0x745],
  [0x747, 0x747],
  [0x749, 0x74a],
  [0x7eb, 0x7f1],
  [0x7f3, 0x7f3],
  [0x816, 0x819],
  [0x81b, 0x823],
  [0x825, 0x827],
  [0x829, 0x82d],
  [0x951, 0x951],
  [0x953, 0x954],
  [0xf82, 0xf83],
  [0xf86, 0xf87],
  [0x135d, 0x135f],
  [0x17dd, 0x17dd],
  [0x193a, 0x193a],
  [0x1a17, 0x1a17],
  [0x1a75, 0x1a7c],
  [0x1b6b, 0x1b6b],
  [0x1b6d, 0x1b73],
  [0x1cd0, 0x1cd2],
  [0x1cda, 0x1cdb],
  [0x1ce0, 0x1ce0],
  [0x1dc0, 0x1dc1],
  [0x1dc3, 0x1dc9],
  [0x1dcb, 0x1dcc],
  [0x1dd1, 0x1de6],
  [0x1dfe, 0x1dfe],
  [0x20d0, 0x20d1],
  [0x20d4, 0x20d7],
  [0x20db, 0x20dc],
  [0x20e1, 0x20e1],
  [0x20e7, 0x20e7],
  [0x20e9, 0x20e9],
  [0x20f0, 0x20f0],
  [0x2cef, 0x2cf1],
  [0x2de0, 0x2dff],
  [0xa66f, 0xa66f],
  [0xa67c, 0xa67d],
  [0xa6f0, 0xa6f1],
  [0xa8e0, 0xa8f1],
  [0xaab0, 0xaab0],
  [0xaab2, 0xaab3],
  [0xaab7, 0xaab8],
  [0xaabe, 0xaabf],
  [0xaac1, 0xaac1],
  [0xfe20, 0xfe26],
  [0x10a0f, 0x10a0f],
  [0x10a38, 0x10a38],
  [0x1d185, 0x1d189],
  [0x1d1aa, 0x1d1ad],
  [0x1d242, 0x1d244],
] as const)
  for (let c: number = start; c <= end; c++) marks.set(c, marks.size)

const colorId = (color: TextColor | undefined) =>
  typeof color === 'number' ? color : color ? parseInt(color.slice(1), 16) : 0
export const placeholder = '\u{10eeee}'
type Run = {
  id: number
  placement: number
  row: number
  column: number
  length: number
  x: number
  y: number
}

// Decode only Ghostty's grapheme runs. The active viewport, horizontal
// clipping and the contents of scrolled lines continue to come from the VT.
export function placeholders(screen: Screen, emit: (run: Run) => void) {
  for (const [y, line] of screen.lines.entries()) {
    if (!line.text.includes(placeholder)) continue
    let run: Run | undefined
    for (const span of line.spans) {
      let x = span.x
      for (const text of span.width === span.cellWidth
        ? [span.text]
        : span.text) {
        if (!text.startsWith(placeholder)) {
          x += span.cellWidth
          continue
        }
        const low = colorId(span.style.foreground),
          placement = colorId(span.style.underlineColor)
        const codes = Array.from(text.slice(placeholder.length), (c) =>
          marks.get(c.codePointAt(0)!),
        )
        const next =
          run &&
          x === run.x + run.length &&
          run.placement === placement &&
          (run.id & 0xffffff) === low &&
          (codes.length === 0 || codes[0] === run.row) &&
          (codes.length < 2 || codes[1] === run.column + run.length) &&
          (codes.length < 3 || codes[2] === run.id >>> 24)
        if (run && next) run.length++
        else {
          if (run) emit(run)
          run = undefined
          const row = codes[0] ?? 0,
            column = codes[1] ?? 0,
            high = codes[2] ?? 0
          if (codes.length <= 3 && !codes.includes(undefined) && high <= 255)
            run = {
              id: low + high * 0x1000000,
              placement,
              row,
              column,
              length: 1,
              x,
              y,
            }
        }
        x += span.cellWidth
      }
    }
    if (run) emit(run)
  }
}

export function clipVirtual(
  rect: ImagePlacement,
  run: Run,
  cols: number,
  rows: number,
) {
  // Clip the letterboxed image to the cells that survived the redraw.
  const x = Math.max(rect.x, run.column),
    y = Math.max(rect.y, run.row)
  const width = Math.min(rect.x + rect.width, run.column + run.length, cols) - x
  const height = Math.min(rect.y + rect.height, run.row + 1, rows) - y
  if (width <= 0 || height <= 0) return
  return {
    id: rect.id,
    z: rect.z,
    x: run.x + x - run.column,
    y: run.y + y - run.row,
    width,
    height,
    sx: rect.sx + ((x - rect.x) * rect.sw) / rect.width,
    sy: rect.sy + ((y - rect.y) * rect.sh) / rect.height,
    sw: (width * rect.sw) / rect.width,
    sh: (height * rect.sh) / rect.height,
  }
}
