import { test } from 'node:test'
import { build } from 'esbuild'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { regular } from '../packages/session/src/node/review.mjs'
import { buildDiskPlan as plan } from '../packaging/review-disk.mjs'
import type { ReviewDisk as SessionDisk } from '../packages/session/src/review-types.ts'
import {
  buildDiskPlan,
  buildReviewLayer,
  buildReviewWarm,
  inspectReview,
  packReview,
  reviewMetadata,
  type ReviewDisk,
  type ReviewProfile,
} from '../packages/session/src/build.mjs'

test('The Node entry has no product, CLI, installer script or repository dependencies outside the SDK packages', async () => {
  const { metafile } = await build({
    entryPoints: ['packages/session/src/build.mjs'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    metafile: true,
    write: false,
  })
  for (const input of Object.keys(metafile.inputs))
    assert.match(input, /^packages\/(session|protocol)\/src\//)
})

const block = 4096
const image = Uint8Array.from({ length: 3 * block }, (_, i) =>
  Math.floor(i / block),
)
const url = '/public/linux.erofs'
const profile: ReviewProfile = {
  bytes: image.length,
  sha256: hash('sha256', image),
  ranges: [
    [block * 2, block],
    [0, block],
  ],
}

test('The Node entry builds inert public review bytes and a separate index without project execution', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'potty-build-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  mkdirSync(join(directory, 'dist'))
  mkdirSync(join(directory, 'server'))
  writeFileSync(
    join(directory, 'app.json'),
    JSON.stringify({
      argv: ['/usr/local/bin/node', 'app.mjs'],
      port: 3000,
      backend: ['/api'],
    }),
  )
  writeFileSync(
    join(directory, 'server/app.mjs'),
    'throw Error("project code must not run")',
  )
  writeFileSync(join(directory, 'dist/index.html'), 'x'.repeat(block))
  const source = join(directory, 'dist/index.html')
  for (const limit of [block - 1, Infinity, NaN, 1.5, 64 * 1024 * 1024 + 1])
    assert.throws(() => regular(source, limit))
  assert.equal(regular(source, block).length, block)
  const bytes = packReview(directory)
  assert.deepEqual(inspectReview(bytes), {
    version: 1,
    runtime: 'node',
    services: ['app'],
  })
  const metadata = reviewMetadata({
    version: 1,
    repository: 'test/app',
    pr: 32,
    sha: 'a'.repeat(40),
    digest: hash('sha256', bytes),
    bytes: bytes.length,
    visibility: 'public',
    expiresAt: Date.now() + 60000,
  })
  const id = hash('sha256', JSON.stringify(metadata))
  assert.equal(buildReviewLayer(id, metadata, bytes)?.length, 80)
  assert.throws(() => buildReviewLayer(id, metadata, bytes.slice().fill(42)))
  assert.throws(() => inspectReview(bytes.subarray(0, bytes.length - 1)))
})

test('Reject unsafe profile numbers, overlap and invalid shapes before the range hashing loop', (t) => {
  // A guard prevents a regression involving Infinity from hanging the suite.
  const source = image.slice()
  const entered = t.mock.method(source, 'subarray', () => {
    throw Error('Entered range loop')
  })
  for (const ranges of [
    [[Infinity, block]],
    [[0, Infinity]],
    [[NaN, block]],
    [[-block, block]],
    [[Number.MAX_SAFE_INTEGER + 1, block]],
    [[0, 0]],
    [[0, -block]],
    [[0, block - 1]],
    [[0, block + 1]],
    [[1, block]],
    [[block + 0.5, block]],
    [[image.length, block]],
    [[block, 3 * block]],
    [[0, block, 0]],
    [
      [0, block],
      [0, block],
    ],
    [
      [block, 2 * block],
      [0, 2 * block],
    ],
    [null],
    {},
    new Array(4097),
  ]) {
    assert.throws(() => plan(source, url, ranges as unknown[]))
  }
  assert.equal(entered.mock.callCount(), 0)
  for (const invalid of [
    { length: Infinity },
    new DataView(new ArrayBuffer(block)),
    new Uint8Array(0),
    new Uint8Array(block + 1),
  ])
    assert.throws(() => plan(invalid, url))
  assert.throws(() =>
    plan(new Uint8Array(129 * block), url, [[0, 129 * block]]),
  )
})

test('Bound the public profile to the exact image and installer path', () => {
  const disk: SessionDisk = buildDiskPlan(image, url, profile)
  assert.deepEqual(disk, plan(image, url, [...profile.ranges]))
  assert.deepEqual(disk.prefetch, [2, 0])
  assert.deepEqual(buildDiskPlan(image, url).prefetch, [])
  assert(buildReviewWarm(image, disk))
  assert.throws(() => buildDiskPlan(image.slice().fill(42), url, profile))
  for (const bad of [
    null,
    profile.ranges,
    { ...profile, bytes: block },
    { ...profile, sha256: 'bad' },
    { ...profile, ranges: null },
    { ...profile, ranges: [[0, Infinity]] },
    { ...profile, ranges: new Array(513) },
  ])
    assert.throws(() => buildDiskPlan(image, url, bad as ReviewProfile))
  for (const path of [
    '',
    'disk',
    '//remote.invalid/disk',
    '/x/..',
    '/x/./disk',
    '/a//b',
    'https://bad.invalid',
    '/a?secret',
    '/a#x',
    '/a\\b',
    '/a/%2e%2e/b',
    '/a\nb',
  ]) {
    assert.throws(() => buildDiskPlan(image, path))
    assert.throws(() => buildReviewWarm(image, disk, path))
    assert.throws(() => buildReviewWarm(image, { ...disk, url: path }))
  }
})

test('Startup packs use profile order and verify every supplied disk range against the source bytes', () => {
  const disk = buildDiskPlan(image, url, profile)
  const pack = buildReviewWarm(image, disk, undefined, 512)
  assert(pack)
  const expected = Buffer.concat([
    image.subarray(2 * block),
    image.subarray(0, block),
  ])
  assert.equal(Buffer.compare(pack.bytes, expected), 0)
  assert.equal(pack.template.url, '/' + hash('sha256', expected) + '.pack')
  assert.equal(pack.template.image, disk.sha256)
  assert.equal(pack.template.memoryMiB, 512)
  assert.equal(buildReviewWarm(image, buildDiskPlan(image, url)), undefined)
  assert.throws(() => buildReviewWarm(image, disk, url))
  assert.throws(() => buildReviewWarm(image, disk, undefined, 64))
  assert.throws(() => buildReviewWarm(image.slice().fill(9), disk))
  for (const patch of [
    { ranges: [[Infinity, '0'.repeat(64)]] },
    { prefetch: [2, 2] },
    { bytes: Infinity },
    { sha256: 'a'.repeat(64) },
    { prefetch: [1000] },
    {
      ranges: disk.ranges.map(([n, d], i) => [n, i === 1 ? '0'.repeat(64) : d]),
    },
  ])
    assert.throws(() =>
      buildReviewWarm(image, { ...disk, ...patch } as ReviewDisk),
    )
})
