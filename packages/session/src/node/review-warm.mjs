// Trusted installer input only. This pack contains contiguous slices of
// the read-only disk in the exact order requested by the startup profile.
// It has no snapshot, guest execution, project input or service state.
import { hash } from 'node:crypto'
import { GUEST_BUILD } from '../../../protocol/src/files.ts'
import { validateDisk } from '../review-disk.ts'

export function buildReviewWarm(image, disk, url, memoryMiB = 384) {
  const plan = validateDisk(disk, (value) => value)
  if (!plan.prefetch.length) return
  if (
    image.length !== plan.bytes ||
    hash('sha256', image) !== plan.sha256 ||
    !Number.isInteger(memoryMiB) ||
    memoryMiB < 256 ||
    memoryMiB > 1024
  )
    throw Error('Expected the trusted review image and memory budget')
  let start = 0
  const blocks = plan.ranges.map(([length]) => {
    const block = image.subarray(start, start + length)
    start += length
    return block
  })
  const bytes = Buffer.concat(plan.prefetch.map((index) => blocks[index]))
  const sha256 = hash('sha256', bytes)
  return {
    template: {
      url: url ?? '/' + sha256 + '.pack',
      sha256,
      bytes: bytes.length,
      kernel: GUEST_BUILD,
      image: plan.sha256,
      memoryMiB,
    },
    bytes,
  }
}

// Keep file boundaries between verified ranges. Small early responses let
// Linux run while the browser downloads larger groups of interpreter pages.
export function splitReviewWarm(disk, pack, local = (url) => url) {
  const { template, bytes } = pack
  if (disk.template || disk.segments || !template)
    throw Error('Expected the original disk plan and startup pack')
  const { kernel, image, memoryMiB } = template
  const plan = validateDisk({ ...disk, template }, local)
  if (
    !(bytes instanceof Uint8Array) ||
    image !== plan.sha256 ||
    kernel !== GUEST_BUILD ||
    plan.template.url === plan.url ||
    bytes.length !== template.bytes ||
    hash('sha256', bytes) !== template.sha256
  )
    throw Error('Invalid startup pack')
  const sizes = [512, 896, 1024, 2048, 2048, 4096, 6144]
  const files = []
  const parts = []
  let start = 0,
    offset = 0,
    count = 0
  function flush() {
    const data = bytes.subarray(start, offset)
    const sha256 = hash('sha256', data)
    const url = '/' + sha256 + '.pack'
    files.push({ url, bytes: data })
    parts.push({ url, bytes: data.length, sha256, count })
    start = offset
    count = 0
  }
  for (const index of plan.prefetch) {
    const [length, expected] = plan.ranges[index]
    if (hash('sha256', bytes.subarray(offset, offset + length)) !== expected)
      throw Error('Invalid startup pack range')
    if (count && offset + length - start > (sizes[parts.length] ?? 8192) * 1024)
      flush()
    offset += length
    count++
  }
  if (offset !== bytes.length) throw Error('Incorrect startup pack size')
  flush()
  if (parts.some((part) => part.url === plan.url))
    throw Error('Image and segment paths must differ')
  const { segments } = validateDisk(
    { ...disk, segments: { kernel, image, memoryMiB, parts } },
    local,
  )
  return { segments, files }
}
