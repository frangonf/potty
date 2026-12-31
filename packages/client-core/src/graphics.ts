import type {
  Cell,
  Snapshot,
  Graphics,
  ImageTile,
  ImagePlacement,
} from '@potty/protocol'
import { restoreImages } from '../../protocol/src/images.ts'

type Surface = {
  canvas: HTMLCanvasElement
  context: CanvasRenderingContext2D
  tiles: ImageTile[]
}

function upload(
  surface: Surface,
  tile: ImageTile,
  x: number,
  y: number,
  side: number,
) {
  const { canvas, context } = surface
  const pixels = context.createImageData(
    Math.min(side, canvas.width - x),
    Math.min(side, canvas.height - y),
  )
  const bytes = new Uint8Array(pixels.data.buffer) as Uint8Array & {
    setFromBase64?(data: string): unknown
  }
  if (bytes.setFromBase64) bytes.setFromBase64(tile.rgba)
  else {
    const data = atob(tile.rgba)
    for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i)
  }
  context.putImageData(pixels, x, y)
}

// One sRGB canvas per visible image. Keeping the tiles in one surface also
// avoids seams when scaling or cropping across a damaged tile boundary.
export class ImageLayers {
  #doc: Document
  #images = new Map<number, Surface>()
  #placements: ImagePlacement[] = []
  #index = 0
  constructor(doc: Document) {
    this.#doc = doc
  }

  #release(id: number, surface: Surface) {
    surface.canvas.width = surface.canvas.height = 0
    this.#images.delete(id)
  }
  clear() {
    for (const [id, surface] of this.#images) this.#release(id, surface)
    this.#placements = []
  }

  update(graphics?: Graphics) {
    if (!graphics) return this.clear()
    try {
      // mountTerminal is also a public entry point for custom providers.
      // Check the whole budget before allocating any backing surfaces.
      const { images, placements, tileSize } = restoreImages(graphics)
      for (const [id, surface] of this.#images) {
        const next = images.find((image) => image.id === id)
        if (
          !next ||
          next.width !== surface.canvas.width ||
          next.height !== surface.canvas.height
        )
          this.#release(id, surface)
      }
      for (const { id, width, height, tiles } of images) {
        let surface = this.#images.get(id)
        if (!surface) {
          const canvas = this.#doc.createElement('canvas')
          canvas.width = width
          canvas.height = height
          const context = canvas.getContext('2d', { colorSpace: 'srgb' })
          if (!context) throw Error('Missing image context')
          surface = { canvas, context, tiles: [] }
          this.#images.set(id, surface)
        }
        const cols = Math.ceil(width / tileSize)
        for (const [i, tile] of tiles.entries()) {
          const previous = surface.tiles[i]
          if (
            previous === tile ||
            (previous?.key === tile.key && previous.rgba === tile.rgba)
          )
            continue
          upload(
            surface,
            tile,
            (i % cols) * tileSize,
            Math.floor(i / cols) * tileSize,
            tileSize,
          )
        }
        surface.tiles = tiles
      }
      this.#placements = placements.sort((a, b) => a.z - b.z || a.id - b.id)
      this.#index = 0
    } catch {
      // Invalid external frames and exhausted canvas budgets must not take
      // down the text terminal, or leave stale pixels from the previous PTY.
      this.clear()
    }
  }

  backgrounds(
    context: CanvasRenderingContext2D,
    cells: Cell[],
    cw: number,
    ch: number,
    foreground: string,
  ) {
    this.below(context, cw, ch, -1073741824)
    for (const cell of cells) {
      const background = cell.inverse
        ? cell.foreground || foreground
        : cell.background
      if (!background) continue
      context.fillStyle = background
      context.fillRect(
        cell.col * cw,
        cell.row * ch,
        Math.max(1, cell.width || 1) * cw,
        ch,
      )
    }
    this.below(context, cw, ch, 0)
  }

  below(
    context: CanvasRenderingContext2D,
    cw: number,
    ch: number,
    limit: number,
  ) {
    while (this.#index < this.#placements.length) {
      const { id, x, y, width, height, sx, sy, sw, sh, z } =
        this.#placements[this.#index]!
      if (z >= limit) break
      this.#index++
      context.drawImage(
        this.#images.get(id)!.canvas,
        sx,
        sy,
        sw,
        sh,
        x * cw,
        y * ch,
        width * cw,
        height * ch,
      )
    }
  }
}

// For hosts that draw their own selectable text. Both backing stores span
// exactly the grid, with the caller's glyphs between them. Neither surface
// attaches to the PTY, accepts input or parses escape sequences.
export function createGraphicsRenderer(
  below: HTMLCanvasElement,
  above: HTMLCanvasElement,
) {
  const under = below.getContext('2d', { colorSpace: 'srgb' })
  const over = above.getContext('2d', { colorSpace: 'srgb' })
  if (!under || !over || above === below)
    throw Error('Two separate image canvases are required')
  const images = new ImageLayers(below.ownerDocument)
  let disposed = false
  function clear() {
    under!.clearRect(0, 0, below.width, below.height)
    over!.clearRect(0, 0, above.width, above.height)
  }
  return {
    render(snapshot: Snapshot, foreground = '#d8e4ed') {
      if (disposed) return
      clear()
      if (below.width !== above.width || below.height !== above.height)
        throw Error('Image canvas sizes must agree')
      const w = below.width / snapshot.cols,
        h = below.height / snapshot.rows
      images.update(snapshot.graphics)
      images.backgrounds(under, snapshot.cells, w, h, foreground)
      images.below(over, w, h, Infinity)
    },
    dispose() {
      if (disposed) return
      disposed = true
      images.clear()
      clear()
    },
  }
}
