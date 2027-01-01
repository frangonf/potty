import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  imageRoot,
  reviewProfile,
  trustedImage,
} from '../packaging/review-images.mjs'
import { buildDiskPlan } from '../packaging/review-disk.mjs'
import { buildReviewWarm } from '../packaging/review-warm.mjs'

test('ordinary and optional range profiles must match runtime, digest and disk length', () => {
  for (const [runtime, file] of [
    ['node', 'branch-profile'],
    ['node', 'review-node-profile'],
    ['fastapi', 'branch-fastapi-profile'],
    ['fastapi', 'review-python-profile'],
    ['vite', 'review-vite-profile'],
  ] as const) {
    const profile = JSON.parse(
      readFileSync('packaging/' + file + '.json', 'utf8'),
    )
    const { sha256, bytes } = profile
    assert.deepEqual(reviewProfile(runtime, sha256, bytes), profile)
    assert.equal(
      reviewProfile(runtime === 'fastapi' ? 'node' : 'fastapi', sha256, bytes),
      undefined,
    )
    assert.equal(reviewProfile(runtime, sha256, bytes - 1), undefined)
    assert.equal(reviewProfile(runtime, '0'.repeat(64), bytes), undefined)
  }
})
test('Nix output links work in tests but unprofiled images cannot be mistaken for a pinned guest', (t) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'review-profile-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const candidate = join(root, 'image')
  const link = join(root, 'link')
  mkdirSync(candidate)
  symlinkSync(candidate, link)
  writeFileSync(join(candidate, 'base.erofs'), Buffer.alloc(4096))
  for (const [runtime, variable] of [
    ['node', 'POTTY_BRANCH_BASE'],
    ['fastapi', 'POTTY_FASTAPI_BASE'],
    ['vite', 'POTTY_VITE_BASE'],
  ] as const) {
    const env = { [variable]: link }
    assert.equal(imageRoot(runtime, env), candidate)
    assert.throws(() => trustedImage(runtime, env), /profile/)
  }
})
test('an installed pack URL changes when the read order changes on the exact same disk', () => {
  const disk = Buffer.alloc(8192)
  disk.fill(1, 4096)
  const order = [
    [0, 4096],
    [4096, 4096],
  ]
  const packs = [order, order.toReversed()].map((ranges) => {
    const plan = buildDiskPlan(disk, '/base.erofs', ranges)
    const result = buildReviewWarm(disk, plan)
    assert.ok(result)
    assert.equal(
      result.template.url,
      '/' + hash('sha256', result.bytes) + '.pack',
    )
    return result.template
  })
  assert.equal(packs[0]!.image, packs[1]!.image)
  assert.notEqual(packs[0]!.url, packs[1]!.url)
})
