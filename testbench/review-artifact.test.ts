import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  symlinkSync,
  writeFileSync,
  rmSync,
  mkdirSync,
  linkSync,
} from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { hash } from 'node:crypto'
import * as fc from 'fast-check'
import { packReview, inspectReview } from '../packaging/review.mjs'
import {
  parseReview as parse,
  reviewManifest,
  serviceOrder,
  reviewMetadata,
  encodeReview,
} from '../dist/runtime/packages/protocol/review.mjs'

const parseReview =
  parse as typeof import('../packages/protocol/src/review.ts').parseReview
const proto = {
  argv: ['/usr/local/bin/node', 'index.js'],
  port: 3000,
  backend: ['/api'],
}
const api = {
  argv: proto.argv,
  port: 3000,
  paths: ['/api'],
  health: '/api/status',
}
const client = {
  argv: ['/bin/sh', 'dev.sh'],
  port: 5173,
  paths: ['/'],
  dependsOn: ['api'],
}
const config = {
  version: 1,
  runtime: 'node',
  memoryMiB: 384,
  services: { ui: client, api },
  preview: { service: 'api', layout: 'split' },
  development: 'ui',
  editable: ['index.js'],
  network: 'offline',
}

function fixture(t: TestContext, settings: unknown = proto) {
  const root = mkdtempSync(join(tmpdir(), 'potty-pack-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'dist'))
  mkdirSync(join(root, 'server'))
  writeFileSync(join(root, 'app.json'), JSON.stringify(settings))
  writeFileSync(join(root, 'server/index.js'), 'throw Error("do not run")')
  writeFileSync(join(root, 'dist/index.html'), '<script>throw 1</script>')
  return root
}

test('the legacy CI output upgrades to an inert deterministic portable review', (t) => {
  const root = fixture(t)
  const one = packReview(root)
  assert.deepEqual(one, packReview(root))
  const parsed = parseReview(one)
  assert.deepEqual(parsed.manifest.services.app!.argv, proto.argv)
  assert.equal(parsed.manifest.network, 'offline')
  assert.deepEqual(inspectReview(one), {
    version: 1,
    runtime: 'node',
    services: ['app'],
  })
  assert.deepEqual(
    parsed.files.map((entry: { path: string }) => entry.path),
    ['dist/index.html', 'server/index.js'],
  )
  writeFileSync(join(root, 'dist/index.html'), 'changed')
  assert.notEqual(hash('sha256', one), hash('sha256', packReview(root)))
})

test('service order separates review from explicit development, with stable dependency order', (t) => {
  const { manifest } = parseReview(packReview(fixture(t, config)))
  assert.deepEqual(serviceOrder(manifest, false), ['api'])
  assert.deepEqual(serviceOrder(manifest, true), ['api', 'ui'])
  assert.equal(manifest.services.ui!.restart, 'never')
  assert.equal(manifest.services.api!.health, '/api/status')
})

test('inventory objects have one byte representation even when the JSON values agree', (t) => {
  const bytes = Buffer.from(packReview(fixture(t)))
  const length = bytes.readUInt32BE(8)
  const header = JSON.parse(bytes.toString('utf8', 12, 12 + length))
  const { path, size } = header.files[0]
  header.files[0] = { size, path }
  assert.equal(bytes.write(JSON.stringify(header), 12), length)
  assert.throws(() => parseReview(bytes), /Noncanonical/)
})

test('configuration cannot grant access, introduce cycles or smuggle unbounded service input', () => {
  for (const extra of [
    { version: 2 },
    { network: 'internet' },
    { secrets: ['DB_URL'] },
    { assets: 'https://other.invalid' },
    { memoryMiB: 4096 },
    { runtime: 'native' },
    { preview: { service: 'other' } },
    { editable: ['../other'] },
    { development: 'api' },
    ...[
      { port: 5173 },
      { port: 80 },
      { argv: ['node'] },
      { argv: ['/app', '\0'] },
      { paths: ['/__potty/'] },
      { paths: ['/../bad'] },
      { health: '//localhost' },
      { cwd: '../a' },
      { restart: 'always' },
      { dependsOn: ['ui'] },
      { dependsOn: ['missing'] },
      { env: { X: 'x' } },
      { argv: Array(100).fill('/bin/sh') },
    ].map((change) => ({
      services: { ui: client, api: { ...api, ...change } },
    })),
  ])
    assert.throws(
      () => reviewManifest({ ...config, ...extra }),
      Error,
      JSON.stringify(extra),
    )
})

test('packer refuses hidden files, links, duplicate paths, excess bytes and missing editor files', (t) => {
  const source = fixture(t)
  for (const path of [
    'dist/.env',
    'server/.git',
    'dist/__potty',
    'server/id_rsa',
  ]) {
    const file = join(source, path)
    writeFileSync(file, 'no')
    assert.throws(() => packReview(source))
    rmSync(file)
  }
  assert.throws(
    () => packReview(fixture(t, { ...config, editable: ['missing.js'] })),
    /editable/i,
  )
  const file = join(source, 'dist/more')
  symlinkSync('../server/index.js', file)
  assert.throws(() => packReview(source))
  rmSync(file)
  linkSync(join(source, 'server/index.js'), file)
  assert.throws(() => packReview(source))
  const { manifest, files } = parseReview(packReview(fixture(t)))
  for (const path of [
    '../foo',
    'server/../../',
    'dist/a b',
    'server/index.js/sub',
    'dist/index.html',
    'server/.x',
    'dist/a\\b',
    'dist/%2e%2e',
  ]) {
    assert.throws(
      () =>
        encodeReview(manifest, [...files, { path, bytes: Uint8Array.of(1) }]),
      Error,
      path,
    )
  }
  assert.throws(() =>
    encodeReview(manifest, [
      ...files,
      { path: 'server/test', bytes: new Uint8Array(64 * 1024 * 1024) },
    ]),
  )
})

test('metadata is revision-bound and expires even if the bytes are cached', () => {
  const now = Date.now()
  const valid = {
    version: 1,
    repository: 'test/project',
    pr: 100,
    sha: 'a'.repeat(40),
    digest: '0'.repeat(64),
    bytes: 50,
    expiresAt: now + 60_000,
    visibility: 'private',
  }
  assert.deepEqual(reviewMetadata(valid, now), valid)
  assert.throws(() => reviewMetadata(valid, now + 60_000), /expired/i)
  for (const change of [
    { repository: '../bad' },
    { sha: 'a' },
    { pr: 0 },
    { bytes: -1 },
    { bytes: 1e9 },
    { visibility: 'guest' },
    { origin: 'https://x.invalid' },
  ])
    assert.throws(() => reviewMetadata({ ...valid, ...change }, now))
})

test('inventory decoding rejects ambiguity, truncation and trailing data', (t) => {
  const bytes = packReview(fixture(t))
  const before = Buffer.from(bytes)
  for (let i = 0; i < bytes.length; i++)
    assert.throws(() => parseReview(bytes.slice(0, i)))
  assert.throws(() => parseReview(Buffer.concat([bytes, Buffer.from([1])])))
  const { manifest, files } = parseReview(bytes)
  assert.deepEqual(Buffer.from(encodeReview(manifest, files)), before)
  assert.equal(
    new TextDecoder().decode(files[1]!.bytes),
    'throw Error("do not run")',
  )
  fc.assert(
    fc.property(fc.uint8Array({ maxLength: 512 }), (payload) => {
      const input = [...files, { path: 'server/test.dat', bytes: payload }]
      const output = parseReview(encodeReview(manifest, input))
      assert.deepEqual(output.files.at(-1)!.bytes, payload)
    }),
    { seed: 314159, numRuns: 100 },
  )
})
