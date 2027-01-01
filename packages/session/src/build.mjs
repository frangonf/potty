// Bundle these pure build and inspection exports for Node. No hosting,
// publication, guest execution or browser session is created here.
import { hash } from 'node:crypto'
import { buildDiskPlan as plan, imageSize } from './node/review-disk.mjs'
import {
  buildReviewWarm as warm,
  splitReviewWarm as split,
} from './node/review-warm.mjs'
import { validateDisk } from './review-disk.ts'

export { packReview, inspectReview, reviewMetadata } from './node/review.mjs'
export { buildReviewLayer } from './node/review-layer.mjs'

// There is no browser origin on the installer. Accept only simple,
// root-relative paths, excluding credentials, escapes and dot segments.
function local(url) {
  if (
    typeof url !== 'string' ||
    url.length > 2048 ||
    !/^(?:\/[a-zA-Z0-9_@+-][a-zA-Z0-9_@+.-]*)+$/.test(url)
  )
    throw Error('Expected a root-relative asset path')
  return url
}

export function buildDiskPlan(image, url, profile) {
  const size = imageSize(image)
  local(url)
  if (
    profile !== undefined &&
    (profile?.bytes !== size ||
      typeof profile.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(profile.sha256) ||
      !Array.isArray(profile.ranges) ||
      profile.ranges.length > 512)
  )
    throw Error('Expected a profile for this image')
  const disk = plan(image, url, profile?.ranges)
  if (profile && disk.sha256 !== profile.sha256)
    throw Error('Profile and review image do not match')
  return validateDisk(disk, local)
}

export function buildReviewWarm(image, disk, url, memoryMiB = 384) {
  const size = imageSize(image)
  const checked = validateDisk(disk, local)
  if (
    checked.bytes !== size ||
    checked.template !== undefined ||
    checked.segments !== undefined ||
    !Number.isInteger(memoryMiB) ||
    memoryMiB < 256 ||
    memoryMiB > 1024 ||
    (url !== undefined && local(url) === checked.url)
  )
    throw Error(
      'Expected a matching disk plan, distinct pack path and memory budget',
    )
  let start = 0
  for (const [length, expected] of checked.ranges) {
    if (hash('sha256', image.subarray(start, start + length)) !== expected)
      throw Error('Review image range digest mismatch')
    start += length
  }
  if (!checked.prefetch.length && hash('sha256', image) !== checked.sha256)
    throw Error('Review image digest mismatch')
  const result = warm(image, checked, url, memoryMiB)
  if (result && result.template.url === checked.url)
    throw Error('Image and startup pack paths must differ')
  return result
}

export function splitReviewWarm(disk, pack) {
  return split(disk, pack, local)
}
