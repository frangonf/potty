import * as fc from 'fast-check'

export const sizes = fc.array(fc.integer({ min: 1, max: 16 }), {
  minLength: 1,
  maxLength: 16,
})

export function* chunks(data: Uint8Array, widths: number[]) {
  let offset = 0,
    index = 0
  while (offset < data.length) {
    const n = widths[index++ % widths.length]!
    yield data.subarray(offset, offset + n)
    offset += n
  }
}
