import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import {
  readFileSync,
  mkdtempSync,
  symlinkSync,
  writeFileSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync } from 'node:zlib'
import { test } from 'node:test'
import {
  installedPackage,
  matchFiles,
  verifySiteDisk,
  siteProfiles,
  verifyPacks,
} from '../packaging/review-derived-sources.mjs'
import { buildDiskPlan } from '../packaging/review-disk.mjs'
import { buildReviewWarm } from '../packaging/review-warm.mjs'

const lock = readFileSync('examples/review-vite/runtime/pnpm-lock.yaml', 'utf8')

test('Match both ARM64 binary releases to the nested pnpm lock and official tarball names', () => {
  for (const [name, version, archive] of [
    ['@esbuild/linux-arm64', '0.28.2', 'linux-arm64-0.28.2.tgz'],
    [
      '@rollup/rollup-linux-arm64-gnu',
      '4.71.1',
      'rollup-linux-arm64-gnu-4.71.1.tgz',
    ],
    ['vite', '7.3.8', 'vite-7.3.8.tgz'],
  ] as const) {
    const manifest = { name, version, license: 'MIT' }
    const result = installedPackage(lock, name, manifest)
    assert.equal(
      result.url,
      'https://registry.npmjs.org/' + name + '/-/' + archive,
    )
    assert.match(result.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/)
    assert.throws(() =>
      installedPackage(lock, name, { ...manifest, version: '0.0.0' }),
    )
    assert.throws(() =>
      installedPackage(lock, name, { ...manifest, name: 'other' }),
    )
  }
})

test('Ambiguous, malformed, redirected or unlicensed package releases fail closed', () => {
  const name = 'vite'
  const manifest = { name, version: '7.3.8', license: 'MIT' }
  const digest = 'sha512-' + hash('sha512', 'release', 'base64')
  const resolved = (fields: string) =>
    '  vite@7.3.8:\n    resolution: {' + fields + '}\n'
  const entry = resolved('integrity: ' + digest)
  const parse = (item: string) =>
    installedPackage('packages:\n' + item + '\nsnapshots:\n', name, manifest)
  assert.equal(parse(entry).integrity, digest)
  assert.throws(() => parse(entry + entry))
  assert.throws(() => parse(entry + '    resolution: {tarball: other}\n'))
  assert.throws(() => parse(entry + '\npackages:\n' + entry))
  assert.throws(() => parse(resolved('integrity: sha512-abc')))
  assert.throws(() =>
    parse(resolved('integrity: ' + digest + ', tarball: other')),
  )
  assert.throws(() =>
    installedPackage(lock, name, { ...manifest, license: '' }),
  )
  for (const unsafe of [
    '../foo',
    '@scope/../foo',
    'https://invalid',
    '/vite',
    '.',
  ])
    assert.throws(() =>
      installedPackage(lock, unsafe, { ...manifest, name: unsafe }),
    )
})

test('Match every installed package file against tar members exactly once, including types packages', () => {
  const manifest = Buffer.from('{"name":"test"}')
  const notice = Buffer.from('license text')
  const files = new Map([
    ['package.json', manifest],
    ['LICENSE', notice],
  ])
  const names = ['estree/package.json', 'estree/LICENSE']
  const load = (name: string) => (name.endsWith('LICENSE') ? notice : manifest)
  const entries = matchFiles(files, names, load)
  assert.equal(entries.length, 2)
  assert.equal(
    entries.find((item: { path: string }) => item.path === 'LICENSE')?.sha256,
    hash('sha256', notice),
  )
  assert.throws(() => matchFiles(files, names, () => manifest))
  assert.throws(() => matchFiles(files, names.slice(0, 1), load))
  for (const extra of [
    'estree/LICENSE',
    'other/LICENSE',
    'estree/extra',
    'estree/../LICENSE',
    'estree/-file',
    '/root',
  ])
    assert.throws(() => matchFiles(files, [...names, extra], load))
})

test('Bind the site to the complete installed image, range plan and profile', () => {
  const bytes = Buffer.alloc(8192, 1)
  const profile = {
    bytes: bytes.length,
    sha256: hash('sha256', bytes),
    ranges: [[4096, 4096]],
  }
  const url = '/vite-' + profile.sha256.slice(0, 16) + '.erofs'
  const plan = buildDiskPlan(bytes, url, profile.ranges)
  assert.doesNotThrow(() => verifySiteDisk('vite', bytes, plan, profile))
  const warm = buildReviewWarm(bytes, plan, undefined, 512)
  assert(warm)
  const packed = { ...plan, template: warm.template }
  assert(
    verifySiteDisk('vite', bytes, packed, profile)?.bytes.equals(warm.bytes),
  )
  for (const change of [
    { url: '/other.pack' },
    { sha256: '0'.repeat(64) },
    { kernel: '' },
  ])
    assert.throws(() =>
      verifySiteDisk(
        'vite',
        bytes,
        { ...plan, template: { ...warm.template, ...change } },
        profile,
      ),
    )
  assert.throws(() =>
    verifySiteDisk('vite', Buffer.alloc(bytes.length), plan, profile),
  )
  assert.throws(() =>
    verifySiteDisk('vite', bytes, { ...plan, url: '/other.erofs' }, profile),
  )
  assert.throws(() =>
    verifySiteDisk('vite', bytes, { ...plan, prefetch: [] }, profile),
  )
  assert.throws(() =>
    verifySiteDisk('vite', bytes, { ...plan, ranges: [] }, profile),
  )
})
test('choose the exact deployed variants without trusting a supplied profile path', () => {
  const identity = (name: string) => {
    const { sha256, bytes } = JSON.parse(
      readFileSync('packaging/' + name + '.json', 'utf8'),
    )
    return { sha256, bytes }
  }
  const node = identity('branch-profile')
  const hybrid = identity('review-node-profile')
  const vite = identity('review-vite-profile')
  const fastapi = identity('branch-fastapi-profile')
  const python = identity('review-python-profile')
  assert.deepEqual(siteProfiles({ node }), [['node', 'node']])
  assert.deepEqual(siteProfiles({ node: hybrid }), [['node', 'hybrid']])
  assert.deepEqual(siteProfiles({ node, vite, fastapi }), [
    ['node', 'node'],
    ['vite', 'vite'],
    ['fastapi', 'fastapi'],
  ])
  assert.deepEqual(
    siteProfiles({ node: hybrid, vite, fastapi: python, fastapi512: python }),
    [
      ['node', 'hybrid'],
      ['vite', 'vite'],
      ['fastapi', 'python'],
    ],
  )
  for (const config of [
    {},
    { vite },
    { node: vite },
    { node, vite: node },
    { node, fastapi: node },
    { node, fastapi512: python },
    { node, fastapi, fastapi512: python },
    { node: { ...node, bytes: 1 } },
  ])
    assert.throws(() => siteProfiles(config))
})

test('inventory every pack and optional sidecar and reject stale or unverified runtime files', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'review-site-assets-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bytes = Buffer.alloc(4096, 7)
  const name = hash('sha256', bytes) + '.pack'
  const path = join(root, name)
  const candidates = [{ url: '/' + name, bytes }]
  const br = brotliCompressSync(bytes)
  writeFileSync(path, bytes)
  assert.deepEqual(verifyPacks(root, candidates), [
    { file: name, sha256: hash('sha256', bytes), bytes: bytes.length },
  ])
  writeFileSync(path + '.br', br)
  assert.deepEqual(verifyPacks(root, candidates), [
    {
      file: name,
      sha256: hash('sha256', bytes),
      bytes: bytes.length,
      brBytes: br.length,
      brSha256: hash('sha256', br),
    },
  ])
  writeFileSync(path + '.br', brotliCompressSync(Buffer.alloc(8192, 7)))
  assert.throws(() => verifyPacks(root, candidates))
  rmSync(path + '.br')
  symlinkSync(path, path + '.br')
  assert.throws(() => verifyPacks(root, candidates))
  writeFileSync(path, Buffer.alloc(bytes.length))
  rmSync(path + '.br')
  assert.throws(() => verifyPacks(root, candidates))
  assert.throws(() => verifyPacks(root, [{ url: '/../outside', bytes }]))
})
