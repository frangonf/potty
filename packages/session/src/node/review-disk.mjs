// Keep the trusted image and read plan outside all PR artifacts. Hashing
// each profiled run preserves sparse boot without trusting a cache or ETag.
import { hash } from 'node:crypto'
import { IMAGE_BLOCK, IMAGE_REQUEST } from '../app-limits.ts'

export function imageSize(image) {
  const size = image?.byteLength
  if (
    !(image instanceof Uint8Array) ||
    !(image.buffer instanceof ArrayBuffer) ||
    !Number.isSafeInteger(size) ||
    size !== image.length ||
    size < IMAGE_BLOCK ||
    size > 1024 * 1024 * 1024 ||
    size % IMAGE_BLOCK
  )
    throw Error('Expected an aligned review image of at most 1 GiB')
  return size
}

export function buildDiskPlan(image, url, profile = []) {
  const size = imageSize(image)
  // Validate *before* walking boundaries. In particular a non-finite
  // endpoint would prevent the hashing loop from ever reaching its end.
  // The Qt fallback can supply more than 512 splits with no prefetch.
  const count = profile?.length
  if (
    !Array.isArray(profile) ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > 4096
  )
    throw Error('Invalid review image profile')
  const starts = []
  const intervals = []
  for (let i = 0; i < count; i++) {
    const pair = profile[i]
    if (!Array.isArray(pair) || pair.length !== 2)
      throw Error('Invalid review image interval')
    const offset = pair[0],
      length = pair[1]
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset % IMAGE_BLOCK ||
      !Number.isSafeInteger(length) ||
      length < IMAGE_BLOCK ||
      length > IMAGE_REQUEST ||
      length % IMAGE_BLOCK ||
      offset > size - length
    )
      throw Error('Invalid review image range')
    starts.push(offset)
    intervals.push([offset, offset + length])
  }
  const boundaries = new Set([0, size])
  const hints = new Map()
  let previous = 0
  for (const [offset, end] of intervals.sort(([a], [b]) => a - b)) {
    if (offset < previous) throw Error('Overlapping review image ranges')
    boundaries.add(offset)
    boundaries.add(end)
    previous = end
  }
  const ranges = []
  let begin = 0
  for (const end of [...boundaries].sort((a, b) => a - b)) {
    while (begin < end) {
      if (ranges.length >= 4096) throw Error('Too many review image ranges')
      const length = Math.min(end - begin, IMAGE_REQUEST)
      hints.set(begin, ranges.length)
      ranges.push([
        length,
        hash('sha256', image.subarray(begin, begin + length)),
      ])
      begin += length
    }
  }
  return {
    url,
    bytes: size,
    sha256: hash('sha256', image),
    ranges,
    prefetch: starts.map((offset) => hints.get(offset)),
  }
}
