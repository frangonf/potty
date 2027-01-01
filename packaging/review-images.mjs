// Operator-selected, immutable runtime inputs for the private site and
// acceptance tools. No manifest field can pick an image URL or a Nix file.
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'

const images = {
  node: {
    variable: 'POTTY_BRANCH_BASE',
    profiles: ['branch-profile', 'review-node-profile'],
  },
  fastapi: {
    variable: 'POTTY_FASTAPI_BASE',
    profiles: ['branch-fastapi-profile', 'review-python-profile'],
  },
  vite: { variable: 'POTTY_VITE_BASE', profiles: ['review-vite-profile'] },
}

function selection(runtime) {
  if (!Object.hasOwn(images, runtime)) throw Error('Unknown review runtime')
  return images[runtime]
}

export function imageRoot(runtime, env = process.env) {
  const { variable } = selection(runtime)
  const target = runtime === 'vite' ? 'nix/review-vite.nix' : 'nix/branch.nix'
  const extra = runtime === 'fastapi' ? ['--argstr', 'backend', 'fastapi'] : []
  const path =
    env[variable] ||
    execFileSync('nix-build', ['--no-out-link', target, ...extra], {
      stdio: ['ignore', 'pipe', 'inherit'],
      encoding: 'utf8',
    }).trim()
  return realpathSync(path)
}

export function reviewProfile(runtime, sha256, bytes, memoryMiB) {
  if (runtime === 'fastapi' && memoryMiB === 512) {
    const django = JSON.parse(
      readFileSync(
        new URL('review-django-profile.json', import.meta.url),
        'utf8',
      ),
    )
    return django.find((p) => p.sha256 === sha256 && p.bytes === bytes)
  }
  for (const file of selection(runtime).profiles) {
    const profile = JSON.parse(
      readFileSync(new URL(file + '.json', import.meta.url), 'utf8'),
    )
    if (profile.sha256 === sha256 && profile.bytes === bytes) return profile
  }
}

// Only the segmented installer can reorder the hybrid disk. The trace
// names existing range indices, so it cannot add pages or change boundaries.
export function orderedProfile(runtime, profile, order) {
  if (runtime !== 'node' || !profile) return profile
  order ??= JSON.parse(
    readFileSync(new URL('review-node-order.json', import.meta.url), 'utf8'),
  )
  if (profile.sha256 !== order.sha256) return profile
  const { indices } = order
  if (
    profile.bytes !== order.bytes ||
    hash('sha256', JSON.stringify(profile.ranges)) !== order.rangesSha256 ||
    !Array.isArray(indices) ||
    indices.length !== profile.ranges.length ||
    indices.length > 512 ||
    indices.some((i) => !Number.isInteger(i) || i < 0 || i >= indices.length) ||
    new Set(indices).size !== indices.length
  )
    throw Error('Invalid or stale Node startup order')
  return { ...profile, ranges: indices.map((i) => profile.ranges[i]) }
}

// Acceptance requires an exact match, even for an explicitly supplied path.
export function trustedImage(runtime, env = process.env) {
  const root = imageRoot(runtime, env)
  const source = join(root, 'base.erofs')
  const image = readFileSync(source)
  const profile = reviewProfile(runtime, hash('sha256', image), image.length)
  if (!profile)
    throw Error('No matching ' + runtime + ' review profile for ' + source)
  return { source, image, profile }
}
