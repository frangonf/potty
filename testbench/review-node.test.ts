import assert from 'node:assert/strict'
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { brotliCompressSync } from 'node:zlib'
import {
  IMAGE_BLOCK as block,
  IMAGE_REQUEST as request,
} from '../packages/session/src/app-limits.ts'
import { nodeOrder, nodeRanges } from './review-node.ts'
import { verifyAsset } from '../packaging/review-derived-sources.mjs'
import { orderedProfile } from '../packaging/review-images.mjs'

test('a first-use trace ranks existing ranges, including the first touch inside a longer run', () => {
  const profile = {
    sha256: 'a'.repeat(64),
    bytes: 6 * block,
    ranges: [
      [0, block],
      [block, 2 * block],
      [4 * block, block],
      [5 * block, block],
    ] as [number, number][],
  }
  const order = nodeOrder(
    profile,
    new Set([2 * block, 3 * block, 5 * block, 0]),
  )
  assert.deepEqual(order.indices, [1, 3, 0, 2])
  const selected = orderedProfile('node', profile, order)
  assert.deepEqual(
    selected.ranges,
    order.indices.map((i) => profile.ranges[i]),
  )
  assert.deepEqual(profile.ranges[0], [0, block])
  for (const invalid of [
    [1, 3, 0],
    [1, 3, 0, 3],
    [4, 3, 0, 1],
    [-1, 0, 1, 2],
    [1, 2.5, 0, 3],
  ])
    assert.throws(() =>
      orderedProfile('node', profile, { ...order, indices: invalid }),
    )
  const stale = { ...profile, ranges: profile.ranges.toReversed() }
  assert.throws(() => orderedProfile('node', stale, order))
  assert.throws(() =>
    orderedProfile('node', { ...profile, bytes: 8 * block }, order),
  )
  const another = { ...profile, sha256: 'b'.repeat(64) }
  assert.equal(orderedProfile('node', another, order), another)
  assert.equal(orderedProfile('vite', profile, order), profile)
  assert.equal(orderedProfile('node', undefined), undefined)
  for (const length of [0, -block, 1, request + block, Infinity])
    assert.throws(() =>
      nodeOrder({ ...profile, ranges: [[0, length]] }, new Set()),
    )
})

test('only the pinned hybrid disk has an alternate order and all 294 slices are preserved', () => {
  const read = (file: string) =>
    JSON.parse(readFileSync('packaging/' + file + '.json', 'utf8'))
  const base = read('branch-profile')
  assert.equal(orderedProfile('node', base), base)
  const hybrid = read('review-node-profile')
  const hot = orderedProfile('node', hybrid)
  assert.notDeepEqual(hot.ranges, hybrid.ranges)
  assert.deepEqual(
    hot.ranges.toSorted(
      ([a]: [number, number], [b]: [number, number]) => a - b,
    ),
    hybrid.ranges,
  )
  assert.equal(hot.bytes, hybrid.bytes)
  assert.equal(hot.sha256, hybrid.sha256)
})

test('the installed original and bounded Brotli sidecar must both match the trusted asset', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'node-sidecar-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'asset')
  const bytes = Buffer.alloc(4096, 42)
  const br = brotliCompressSync(bytes)
  writeFileSync(path, bytes)
  writeFileSync(path + '.br', br)
  const asset = verifyAsset(path, bytes)
  assert('brBytes' in asset)
  assert.equal(asset.brBytes, br.length)
  writeFileSync(path + '.br', Buffer.concat([br, Buffer.of(1)]))
  assert.throws(() => verifyAsset(path, bytes))
  for (const other of [
    Buffer.alloc(4096),
    Buffer.alloc(8192),
    Buffer.alloc(4095),
  ]) {
    writeFileSync(path + '.br', brotliCompressSync(other))
    assert.throws(() => verifyAsset(path, bytes))
  }
  writeFileSync(path + '.br', br)
  writeFileSync(path, Buffer.alloc(4096))
  assert.throws(() => verifyAsset(path, bytes))
  writeFileSync(path, bytes)
  symlinkSync(path, path + '-link')
  writeFileSync(path + '-link.br', br)
  assert.throws(() => verifyAsset(path + '-link', bytes))
})

test('Node pack groups only adjacent pages in disk order, within the SDK budgets', () => {
  const pages = Array.from({ length: request / block + 1 }, (_, i) => i * block)
  const late = request * 3
  assert.deepEqual(nodeRanges(new Set([late, ...pages.reverse()])), [
    [0, request],
    [request, block],
    [late, block],
  ])
  for (const offset of [-block, 1, NaN, Infinity])
    assert.throws(() => nodeRanges(new Set([offset])), /offset/)
  assert.throws(() => nodeRanges(new Set()), /budget/)
  assert.throws(
    () =>
      nodeRanges(new Set(Array.from({ length: 513 }, (_, i) => i * request))),
    /budget/,
  )
  assert.throws(
    () =>
      nodeRanges(new Set(Array.from({ length: 16385 }, (_, i) => i * block))),
    /budget/,
  )
})

test('the optional ARM64 Node profile is a bounded set of immutable page offsets', () => {
  const profile = JSON.parse(
    readFileSync('packaging/review-node-profile.json', 'utf8'),
  )
  assert.deepEqual(Object.keys(profile), ['sha256', 'bytes', 'ranges'])
  assert.equal(
    profile.sha256,
    '390966a9200f78c14261eb22bf6ca664d0c962487b98c866dbaff8aaa55f8aee',
  )
  assert.equal(profile.bytes, 183816192)
  assert.equal(profile.ranges.length, 294)
  const pages = new Set<number>()
  for (const [start, length] of profile.ranges) {
    assert(Number.isSafeInteger(start) && start >= 0)
    assert(Number.isSafeInteger(length) && length > 0 && length <= request)
    assert(start + length <= profile.bytes)
    for (let i = start; i < start + length; i += block) pages.add(i)
  }
  assert.equal(pages.size * block, 60039168)
  assert.deepEqual(nodeRanges(pages), profile.ranges)
})
