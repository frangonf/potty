// Optional sibling of the public binary. The trusted static publisher
// chooses the directory and ID. Never accept a sidecar from a PR build.
import { hash } from 'node:crypto'
import { reviewMetadata } from '../../../protocol/src/review.ts'
import {
  LAYER_MAGIC,
  LAYER_RECORD,
  layerSpans,
} from '../../../protocol/src/review-layer.ts'

export function buildReviewLayer(id, metadata, bytes, now = Date.now()) {
  if (metadata.visibility !== 'public') return
  const checked = reviewMetadata(metadata, now)
  if (
    checked.visibility !== 'public' ||
    hash('sha256', JSON.stringify(checked)) !== id ||
    !(bytes instanceof Uint8Array) ||
    bytes.length !== checked.bytes ||
    hash('sha256', bytes) !== checked.digest
  )
    throw Error('Expected the verified public review')
  const spans = layerSpans(bytes)
  if (!spans.length) return
  const layer = Buffer.alloc((spans.length + 1) * LAYER_RECORD)
  layer.write(LAYER_MAGIC)
  layer.write(id, 8, 'hex')
  for (const [index, { start, size }] of spans.entries()) {
    const offset = (index + 1) * LAYER_RECORD
    layer.writeUInt32BE(start, offset)
    layer.writeUInt32BE(size, offset + 4)
    layer.write(
      hash('sha256', bytes.subarray(start, start + size)),
      offset + 8,
      'hex',
    )
  }
  return layer
}
