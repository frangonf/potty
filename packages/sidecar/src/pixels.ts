// Synchronous by design. A device-attributes reply following an image query
// must never overtake the answer to that query, even inside one PTY write.
import { Unzlib } from 'fflate'

export type Pixels = { width: number; height: number; data: Uint8Array }
export const MAX_IMAGE_BYTES = 16 * 1024 * 1024
export const MAX_TRANSFER_BYTES = MAX_IMAGE_BYTES + 128 * 1024

export function dimensions(width: number, height: number) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 4096 ||
    height > 4096 ||
    width * height > MAX_IMAGE_BYTES / 4
  )
    throw Error('Invalid image dimensions')
  return width * height
}

function u32(b: Uint8Array, i: number) {
  return (
    (b[i]! * 0x1000000 + (b[i + 1]! << 16) + (b[i + 2]! << 8) + b[i + 3]!) >>> 0
  )
}

function inflate(bytes: Uint8Array, size: number) {
  // Bound both the destination and work between limit checks. A single
  // compressed block can otherwise run long after the destination is full.
  if (bytes.length < 6 || bytes[1]! & 32) throw Error('Invalid zlib header')
  const result = new Uint8Array(size)
  let written = 0
  const stream = new Unzlib((chunk) => {
    if (chunk.length > size - written) throw Error('Excess decompressed data')
    result.set(chunk, written)
    written += chunk.length
  })
  let offset = 0
  while (bytes.length - offset > 2052) {
    stream.push(bytes.subarray(offset, offset + 2048))
    offset += 2048
  }
  stream.push(bytes.subarray(offset), true)
  if (written !== size) throw Error('Invalid decompressed length')
  // fflate intentionally leaves the Adler sum to the caller.
  let a = 1,
    b = 0
  for (let offset = 0; offset < size; offset += 5552) {
    const end = Math.min(size, offset + 5552)
    for (let i = offset; i < end; i++) {
      a += result[i]!
      b += a
    }
    a %= 65521
    b %= 65521
  }
  if (b * 65536 + a !== u32(bytes, bytes.length - 4))
    throw Error('Invalid zlib checksum')
  return result
}

export function decodePixels(
  bytes: Uint8Array,
  format: number,
  width = 0,
  height = 0,
  compressed = false,
): Pixels {
  if (bytes.length > MAX_TRANSFER_BYTES) throw Error('Image transfer too large')
  if (format === 100 && !compressed) return png(bytes)
  if (format !== 24 && format !== 32) throw Error('Unsupported image format')
  const count = dimensions(width, height)
  const size = count * (format / 8)
  const raw = compressed ? inflate(bytes, size) : bytes
  if (raw.length !== size) throw Error('Invalid image length')
  // An uncompressed view may point into a much larger PTY or transfer buffer.
  if (format === 32)
    return { width, height, data: compressed ? raw : new Uint8Array(raw) }
  const data = new Uint8Array(count * 4)
  for (let i = 0, j = 0; i < size;) {
    data[j++] = raw[i++]!
    data[j++] = raw[i++]!
    data[j++] = raw[i++]!
    data[j++] = 255
  }
  return { width, height, data }
}

const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
  let x = byte
  for (let j = 0; j < 8; j++) x = (x >>> 1) ^ (x & 1 ? 0xedb88320 : 0)
  return x
})

function crc(data: Uint8Array, i: number, end: number) {
  let c = 0xffffffff
  for (; i < end; i++) c = (c >>> 8) ^ crcTable[(c ^ data[i]!) & 0xff]!
  return ~c >>> 0
}

function paeth(a: number, b: number, c: number) {
  const x = Math.abs(b - c),
    y = Math.abs(a - c),
    z = Math.abs(a + b - 2 * c)
  return x <= y && x <= z ? a : y <= z ? b : c
}

const adam7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const

// Only decode pixels. No external resources, animation extensions, profiles,
// comments or metadata get passed to a browser image loader.
function png(bytes: Uint8Array): Pixels {
  const invalid = () => Error('Invalid PNG')
  if (
    bytes.length < 45 ||
    u32(bytes, 0) !== 0x89504e47 ||
    u32(bytes, 4) !== 0x0d0a1a0a ||
    u32(bytes, 8) !== 13 ||
    u32(bytes, 12) !== 0x49484452
  )
    throw invalid()
  const width = u32(bytes, 16),
    height = u32(bytes, 20)
  const count = dimensions(width, height)
  const depth = bytes[24]!,
    color = bytes[25]!,
    interlace = bytes[28]!
  const channels = [1, 0, 3, 1, 2, 0, 4][color]
  if (
    !channels ||
    ![1, 2, 4, 8, 16].includes(depth) ||
    (depth < 8 && color !== 0 && color !== 3) ||
    (color === 3 && depth === 16) ||
    bytes[26] !== 0 ||
    bytes[27] !== 0 ||
    interlace > 1
  )
    throw invalid()

  let palette: Uint8Array | undefined, alpha: Uint8Array | undefined
  let chunks = 0,
    finished = false,
    started = false,
    ended = false,
    used = 0
  const stream = new Uint8Array(bytes.length)
  for (let i = 8; i + 12 <= bytes.length;) {
    const size = u32(bytes, i),
      start = i + 8,
      end = start + size
    if (
      ++chunks > 4096 ||
      end + 4 > bytes.length ||
      crc(bytes, i + 4, end) !== u32(bytes, end)
    )
      throw invalid()
    const kind = u32(bytes, i + 4)
    if (started && kind !== 0x49444154) ended = true
    if (kind === 0x49444154) {
      // IDAT
      if (ended) throw invalid()
      started = true
      stream.set(bytes.subarray(start, end), used)
      used += size
    } else if (kind === 0x504c5445) {
      // PLTE
      if (
        started ||
        palette ||
        !size ||
        size % 3 ||
        size > 768 ||
        color === 0 ||
        color === 4 ||
        (color === 3 && size > 3 * (1 << depth))
      )
        throw invalid()
      palette = bytes.subarray(start, end)
    } else if (kind === 0x74524e53) {
      // tRNS
      if (
        started ||
        alpha ||
        !size ||
        (color === 3
          ? !palette || size > palette.length / 3
          : color === 0
            ? size !== 2
            : color === 2
              ? size !== 6
              : true)
      )
        throw invalid()
      alpha = bytes.subarray(start, end)
    } else if (kind === 0x49454e44) {
      // IEND
      if (size || end + 4 !== bytes.length) throw invalid()
      finished = true
      break
    } else if (i !== 8 && !(bytes[i + 4]! & 32)) throw invalid()
    i = end + 4
  }
  if (!finished || !used || (color === 3 && !palette)) throw invalid()
  const bits = channels * depth,
    stride = Math.ceil(bits / 8)
  const passes = (interlace ? adam7 : [[0, 0, 1, 1] as const])
    .map(([x, y, dx, dy]) => {
      const w = Math.max(0, Math.ceil((width - x) / dx))
      const h = Math.max(0, Math.ceil((height - y) / dy))
      return { x, y, dx, dy, w, h, bytes: Math.ceil((w * bits) / 8) }
    })
    .filter(({ w, h }) => w && h)
  const size = passes.reduce((sum, p) => sum + (p.bytes + 1) * p.h, 0)
  if (size > MAX_TRANSFER_BYTES) throw invalid()
  const raw = inflate(stream.subarray(0, used), size)
  const data = new Uint8Array(count * 4)
  let pos = 0
  for (const p of passes) {
    for (let row = 0; row < p.h; row++) {
      const filter = raw[pos++]!
      if (filter > 4) throw invalid()
      const start = pos
      for (let j = 0; j < p.bytes; j++, pos++) {
        const a = j < stride ? 0 : raw[pos - stride]!
        const b = row ? raw[pos - p.bytes - 1]! : 0
        const c = row && j >= stride ? raw[pos - p.bytes - 1 - stride]! : 0
        raw[pos] =
          raw[pos]! +
          (filter === 0
            ? 0
            : filter === 1
              ? a
              : filter === 2
                ? b
                : filter === 3
                  ? (a + b) >>> 1
                  : paeth(a, b, c))
      }
      for (let x = 0; x < p.w; x++) {
        const to = ((p.y + row * p.dy) * width + p.x + x * p.dx) * 4
        const from = start + Math.floor((x * bits) / 8)
        const step = depth === 16 ? 2 : 1
        const mask = (1 << depth) - 1
        const first =
          depth >= 8
            ? raw[from]!
            : (raw[from]! >> (8 - depth - ((x * depth) % 8))) & mask
        if (color === 3) {
          if (!palette || first * 3 >= palette.length) throw invalid()
          data[to] = palette[first * 3]!
          data[to + 1] = palette[first * 3 + 1]!
          data[to + 2] = palette[first * 3 + 2]!
          data[to + 3] = alpha?.[first] ?? 255
          continue
        }
        const gray = color === 0 || color === 4
        const sample = depth < 8 ? (first * 255) / mask : first
        data[to] = sample
        data[to + 1] = gray ? sample : raw[from + step]!
        data[to + 2] = gray ? sample : raw[from + 2 * step]!
        data[to + 3] =
          color === 4 || color === 6 ? raw[from + (channels - 1) * step]! : 255
        if (alpha) {
          let matches = true
          for (let k = 0; k < channels; k++) {
            const offset = from + k * step
            const value =
              depth === 16
                ? raw[offset]! * 256 + raw[offset + 1]!
                : depth < 8
                  ? first
                  : raw[offset]!
            if (value !== alpha[k * 2]! * 256 + alpha[k * 2 + 1]!)
              matches = false
          }
          if (matches) data[to + 3] = 0
        }
      }
    }
  }
  return { width, height, data }
}

// The clipboard and the DOM never see the source encoding. CPU compositing
// also makes in-place animation edits identical for attached observers.
export function composite(
  dest: Pixels,
  src: Pixels,
  sx: number,
  sy: number,
  w: number,
  h: number,
  dx: number,
  dy: number,
  overwrite: boolean,
) {
  if (
    ![sx, sy, w, h, dx, dy].every((v) => Number.isSafeInteger(v) && v >= 0) ||
    !w ||
    !h ||
    sx + w > src.width ||
    sy + h > src.height ||
    dx + w > dest.width ||
    dy + h > dest.height
  )
    throw Error('Invalid image rectangle')
  const out = dest.data,
    input = src.data
  // A one-pixel scroll edit must not clone a multi-megabyte backing frame.
  // Read rows in memmove order for the general helper's overlapping case.
  // TypedArray.set handles horizontal overlap on replacement.
  const backwards = out === input && dy > sy
  const reverse = out === input && dy === sy && dx > sx && dx < sx + w
  const step = reverse ? -4 : 4
  for (let row = 0; row < h; row++) {
    const y = backwards ? h - row - 1 : row
    let i = ((sy + y) * src.width + sx) * 4,
      j = ((dy + y) * dest.width + dx) * 4
    if (overwrite) {
      out.set(input.subarray(i, i + w * 4), j)
      continue
    }
    if (reverse) {
      i += (w - 1) * 4
      j += (w - 1) * 4
    }
    for (let x = 0; x < w; x++, i += step, j += step) {
      const a = input[i + 3]!
      if (!a) continue
      const b = out[j + 3]! * (1 - a / 255),
        sum = a + b
      for (let k = 0; k < 3; k++)
        out[j + k] = Math.round((input[i + k]! * a + out[j + k]! * b) / sum)
      out[j + 3] = Math.round(sum)
    }
  }
}
