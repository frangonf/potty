// Public static hosting hint. It carries no path, URL, authority or file data.
import { parseReview } from './review.ts'

export const LAYER_MAGIC = 'POTTYL1\n'
export const LAYER_RECORD = 40
export const LAYER_MIN = 4096
export const LAYER_MAX = 1024 * 1024
export const LAYER_COUNT = 256

export type LayerSpan = { start: number; size: number }

/** File-relative splits survive header edits and changes in preceding files.
 * Keep the most useful blocks in the bounded index and never cache headers. */
export function layerSpans(bytes: Uint8Array): LayerSpan[] {
  const spans: LayerSpan[] = []
  for (const file of parseReview(bytes).files) {
    let start = file.bytes.byteOffset - bytes.byteOffset
    let left = file.bytes.length
    while (left >= LAYER_MIN) {
      const size = Math.min(left, LAYER_MAX)
      spans.push({ start, size })
      start += size
      left -= size
    }
  }
  return spans
    .sort((a, b) => b.size - a.size || a.start - b.start)
    .slice(0, LAYER_COUNT)
    .sort((a, b) => a.start - b.start)
}
