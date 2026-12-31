import type { Graphics, ImageTile, Snapshot } from './index.ts'

const SIDE = 128
const MAX_BYTES = 16 * 1024 * 1024
// A 1×4096 image still needs 32 tiles. Rounding both axes adds at
// most (width+height)/128 + 1 <= 41 tiles per image on top of the
// 256 full tiles allowed by the decoded budget.
const MAX_TILES = 3072
// Base64 plus padding and field names, separate from the text frame limit.
export const MAX_UPLOAD = 24 * 1024 * 1024
const known = new WeakSet<ImageTile>()
function invalid(): never {
  throw Error('Invalid terminal graphics')
}
function uint(value: number, max: number) {
  return Number.isSafeInteger(value) && value > 0 && value <= max
}
function packed(bytes: number) {
  return Math.ceil(bytes / 3) * 4
}

function checkTile(tile: ImageTile) {
  if (!tile || typeof tile !== 'object' || Array.isArray(tile)) invalid()
  if (known.has(tile)) return
  const { key, rgba } = tile
  if (
    !uint(key, Number.MAX_SAFE_INTEGER) ||
    Object.keys(tile).length !== 2 ||
    typeof rgba !== 'string' ||
    !rgba.length ||
    rgba.length % 4 ||
    rgba.length > packed(SIDE * SIDE * 4) ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(rgba)
  )
    invalid()
  Object.freeze(tile)
  known.add(tile)
}

function byKey(graphics?: Graphics) {
  const map = new Map<number, ImageTile>()
  if (graphics)
    for (const image of graphics.images)
      for (const tile of image.tiles) map.set(tile.key, tile)
  return map
}

// The in-process representation is always a complete, replayable screen.
// Only transport code may replace a known tile with an empty reference.
export function imageDelta(
  graphics: Graphics,
  base?: Graphics,
  upload?: (t: ImageTile) => void,
): Graphics {
  const prior = byKey(base)
  return {
    ...graphics,
    images: graphics.images.map((image) => ({
      ...image,
      tiles: image.tiles.map((tile) => {
        if (prior.get(tile.key)?.rgba !== tile.rgba) {
          if (!upload) return tile
          upload(tile)
        }
        return { key: tile.key, rgba: '' }
      }),
    })),
  }
}

export function restoreImages(
  input: unknown,
  base?: Graphics | Map<number, ImageTile>,
  incoming?: Map<number, ImageTile>,
): Graphics {
  const g = input as Graphics
  if (
    !g ||
    g.tileSize !== SIDE ||
    !Array.isArray(g.images) ||
    !uint(g.images.length, 64) ||
    !Array.isArray(g.placements) ||
    !uint(g.placements.length, 2048)
  )
    invalid()
  const prior = base instanceof Map ? base : byKey(base)
  const ids = new Map<number, { width: number; height: number }>()
  let bytes = 0
  const keys = new Set<number>()
  const images = []
  for (const image of g.images) {
    if (
      !image ||
      !uint(image.id, 0xffffffff) ||
      ids.has(image.id) ||
      !uint(image.width, 4096) ||
      !uint(image.height, 4096)
    )
      invalid()
    const { id, width, height } = image
    ids.set(id, { width, height })
    bytes += width * height * 4
    const columns = Math.ceil(width / SIDE)
    if (
      bytes > MAX_BYTES ||
      !Array.isArray(image.tiles) ||
      image.tiles.length !== columns * Math.ceil(height / SIDE) ||
      keys.size + image.tiles.length > MAX_TILES
    )
      invalid()
    const tiles: ImageTile[] = []
    for (const [index, entry] of image.tiles.entries()) {
      if (!entry || keys.has(entry.key)) invalid()
      const key = entry.key
      keys.add(key)
      const cached = prior.get(key)
      const uploaded = incoming?.get(key)
      if (
        entry.rgba !== '' &&
        (uploaded || (cached && cached.rgba !== entry.rgba))
      )
        invalid()
      const tile = entry.rgba === '' ? (cached ?? uploaded) : entry
      if (!tile) invalid()
      checkTile(tile)
      const w = Math.min(SIDE, width - (index % columns) * SIDE)
      const h = Math.min(SIDE, height - Math.floor(index / columns) * SIDE)
      const n = w * h * 4
      if (
        tile.rgba.length !== packed(n) ||
        (tile.rgba.endsWith('==') ? 2 : tile.rgba.endsWith('=') ? 1 : 0) !==
          (3 - (n % 3)) % 3
      )
        invalid()
      tiles.push(tile)
    }
    images.push({ id, width, height, tiles })
  }
  if (incoming) for (const key of incoming.keys()) if (!keys.has(key)) invalid()
  const placements = []
  for (const place of g.placements) {
    if (!place) invalid()
    const { id, x, y, width, height, sx, sy, sw, sh, z } = place
    const asset = ids.get(id)
    if (
      !asset ||
      !Number.isInteger(z) ||
      z < -2147483648 ||
      z > 2147483647 ||
      ![x, y, width, height, sx, sy, sw, sh].every(
        (v) => Number.isFinite(v) && Math.abs(v) <= 65536,
      ) ||
      width <= 0 ||
      height <= 0 ||
      sx < 0 ||
      sy < 0 ||
      sw <= 0 ||
      sh <= 0 ||
      sx + sw > asset.width + 1e-6 ||
      sy + sh > asset.height + 1e-6
    )
      invalid()
    placements.push({ id, x, y, width, height, sx, sy, sw, sh, z })
  }
  return { tileSize: SIDE, images, placements }
}

export function validateGraphics(input: unknown): void {
  restoreImages(input)
}

// Logical frames can outgrow the existing JSON line cap. Put each new tile
// on a bounded line before its referencing snapshot in the same socket write.
// Call encode only for a frame selected for delivery, never while coalescing.
export function imageWriter() {
  let base: Graphics | undefined
  return {
    clear() {
      base = undefined
    },
    encode(message: object) {
      const event = message as {
        type?: string
        sessionId?: string
        snapshot?: Snapshot
      }
      const upload: string[] = []
      if (event.type === 'snapshot') {
        const graphics = event.snapshot?.graphics
        if (graphics) {
          validateGraphics(graphics)
          const delta = imageDelta(graphics, base, (tile) =>
            upload.push(
              JSON.stringify({
                type: 'pixels',
                sessionId: event.sessionId,
                tile,
              }) + '\n',
            ),
          )
          message = {
            ...message,
            snapshot: { ...event.snapshot, graphics: delta },
          }
        }
        base = graphics
      }
      const prefix = upload.join('')
      if (prefix.length > MAX_UPLOAD) invalid()
      return { prefix, body: JSON.stringify(message) + '\n' }
    },
  }
}

export function imageReader() {
  // Retain only immutable, validated tiles. Listeners can change the
  // arrays and geometry on their copy of every delivered snapshot.
  let base = new Map<number, ImageTile>()
  let size = 0
  const pending = new Map<number, ImageTile>()
  return {
    add(value: unknown) {
      const tile = value as ImageTile
      checkTile(tile)
      size += tile.rgba.length
      if (
        size > MAX_UPLOAD ||
        pending.size >= MAX_TILES ||
        base.has(tile.key) ||
        pending.has(tile.key)
      )
        invalid()
      pending.set(tile.key, tile)
    },
    restore(snapshot: unknown) {
      const screen = snapshot as Snapshot
      if (screen?.graphics !== undefined) {
        const graphics = restoreImages(screen.graphics, base, pending)
        base = byKey(graphics)
        screen.graphics = graphics
      } else {
        if (pending.size) invalid()
        base.clear()
      }
      pending.clear()
      size = 0
    },
  }
}
