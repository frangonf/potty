import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  IMAGE_BLOCK as block,
  IMAGE_REQUEST as request,
} from '../packages/session/src/app-limits.ts'
import { validateDisk } from '../packages/session/src/review-disk.ts'
import type { ReviewDisk } from '../packages/session/src/review-types.ts'
import { buildDiskPlan } from '../packaging/review-disk.mjs'
import { viteRanges, trustedImage } from '../packaging/review-vite-profile.mjs'

test('Vite profiling refuses unknown images before creating a guest', () => {
  assert.throws(() => trustedImage(Buffer.alloc(block)), /image/)
  assert.throws(() => trustedImage(Buffer.alloc(78938112)), /image/)
})

test('Ranges are stable within each phase, aligned, and split at the HTTP request limit', () => {
  const reads: [number, number][] = [
    [request * 2, 1],
    [block, 2],
    [0, 3],
    [request * 5, 1],
    [request * 5 + block * 2, 2],
  ]
  const expected = [
    [request * 2, block],
    [request * 5, block * 3],
    [0, block * 2],
  ]
  assert.deepEqual(viteRanges(new Map(reads)), expected)
  assert.deepEqual(viteRanges(new Map(reads.reverse())), expected)
  // One short region followed by a dense one fits two requests. Packing
  // the first request greedily would bridge the gap without saving a call.
  const sparseTail = new Map([[0, 0]])
  for (let i = 12 * block; i <= request + block; i += block)
    sparseTail.set(i, 0)
  assert.deepEqual(viteRanges(sparseTail), [
    [0, block],
    [12 * block, request - 10 * block],
  ])
  const length = request / block
  const dense = (size: number) =>
    new Map(Array.from({ length: size }, (_, i) => [i * block, 0]))
  assert.deepEqual(viteRanges(dense(length + 1)), [
    [0, request],
    [request, block],
  ])
  assert.throws(
    () => viteRanges(dense((64 * 1024 * 1024) / block + 1)),
    /budget/,
  )
  const sparse = new Map(
    Array.from({ length: 513 }, (_, i) => [i * request * 2, 0]),
  )
  assert.throws(() => viteRanges(sparse), /budget/)
  assert.throws(() => viteRanges(new Map([[1, 0]])), /offset/)
})

test('Pinned Vite offsets produce an exact sparse disk plan within the review budgets', () => {
  const profile = JSON.parse(
    readFileSync('packaging/review-vite-profile.json', 'utf8'),
  )
  assert.deepEqual(Object.keys(profile), ['sha256', 'bytes', 'ranges'])
  assert.equal(
    profile.sha256,
    '48e7be9037b8bd5a0cccb6fcb340b0947051ef89807d0c32ff5c9c7eda550cc4',
  )
  assert.equal(profile.bytes, 78938112)
  const ranges = profile.ranges as [number, number][]
  assert(ranges.length > 0)
  const disk = validateDisk(
    buildDiskPlan(
      new Uint8Array(profile.bytes),
      '/vite.erofs',
      ranges,
    ) as ReviewDisk,
    (url) => url,
  )
  const offsets: number[] = []
  let start = 0
  for (const [size] of disk.ranges) {
    offsets.push(start)
    start += size
  }
  assert.deepEqual(
    disk.prefetch.map((i) => [offsets[i], disk.ranges[i]![0]]),
    ranges,
  )
})
