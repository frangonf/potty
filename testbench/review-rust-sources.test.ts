import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { deflateSync } from 'node:zlib'
import {
  bindCrates,
  cargoGraph,
  checkCompiler,
  copyNotices,
  layerBinding,
} from '../packaging/review-rust-sources.mjs'
import { outputDirectory } from './fixture.mjs'

const root = {
  name: 'temporal_capi',
  version: '0.2.6',
  source: 'local',
  root: true,
  dependencies: [1],
}
const dep = {
  name: 'foo',
  version: '1.0.0',
  source: 'crates.io',
  kind: 'build',
}
const checksum = 'a'.repeat(64)
const locked = [
  { name: root.name, version: root.version },
  {
    name: dep.name,
    version: dep.version,
    source: 'registry+https://github.com/rust-lang/crates.io-index',
    checksum,
  },
]
const manifests = [
  {
    name: root.name,
    version: root.version,
    source: root.source,
    license: 'MIT OR Apache-2.0',
    notices: ['LICENSE-MIT', 'LICENSE-Apache'],
  },
  {
    name: dep.name,
    version: dep.version,
    source: dep.source,
    license: 'MIT',
    checksum,
    notices: ['LICENSE'],
  },
]

function graph(packages: unknown[], tail = 0) {
  const section = deflateSync(JSON.stringify({ packages }))
  const listing =
    '  [27] .dep-v0 PROGBITS 0000000000000000 000002 ' +
    (section.length + tail).toString(16) +
    ' 00 0 0 1'
  return cargoGraph(
    Buffer.concat([Buffer.alloc(2), section]),
    listing,
    root.version,
  )
}

test('Read the recorded Cargo graph from a bounded ELF section and retain build dependencies', () => {
  assert.deepEqual(graph([root, dep]), [root, dep])
  assert.throws(() => graph([root, dep], 1))
  assert.throws(() => graph([root, dep], -1))
  assert.throws(() => graph([root, dep, dep]))
  assert.throws(() => graph([{ ...root, dependencies: [] }, dep]))
  assert.throws(() => graph([{ ...root, dependencies: [2] }, dep]))
  assert.throws(() => graph([{ ...root, version: 'other' }, dep]))
  assert.throws(() => graph([root, { ...dep, name: '../other' }]))
  assert.throws(() => graph([root, { ...dep, source: 'git' }]))
  assert.throws(() => graph([root, { ...dep, name: 'a'.repeat(2 ** 21) }]))
  assert.throws(() => cargoGraph(Buffer.alloc(2), '', root.version))
})

test('Crate matches require lockfile, registry checksum, license and separate notice evidence', () => {
  const packages = graph([root, dep])
  const results = bindCrates(packages, locked, manifests)
  assert.equal(results[1].kind, 'build')
  assert.equal(results[1].checksum, checksum)
  assert.equal(results[0].license, 'MIT OR Apache-2.0')
  assert.throws(() => bindCrates(packages, locked.slice(1), manifests))
  assert.throws(() => bindCrates(packages, [...locked, ...locked], manifests))
  for (const change of [
    { checksum: '0'.repeat(64) },
    { version: '1.0.1' },
    { name: 'bar' },
    { source: 'local' },
    { notices: [] },
    { license: '' },
  ])
    assert.throws(() =>
      bindCrates(packages, locked, [
        manifests[0],
        { ...manifests[1], ...change },
      ]),
    )
})

test('Require the same compiler commit in upstream source, library report release and guest binary', () => {
  const commit = 'c'.repeat(40)
  const version = '1.100.1'
  const elf = Buffer.from(
    'rustc version 1.100.1 (ccccccccc 2026-11-25) /rustc/' +
      commit +
      '/library/std/src/io/mod.rs',
  )
  checkCompiler(elf, version, commit, commit)
  assert.throws(() => checkCompiler(elf, version, commit, '0'.repeat(40)))
  assert.throws(() => checkCompiler(elf, version, 'c', 'c'))
  assert.throws(() => checkCompiler(elf, '1.100.0', commit, commit))
  assert.throws(() => checkCompiler(Buffer.alloc(4), version, commit, commit))
})

test('A crate may refer to already collected read-only workspace notices', (t) => {
  outputDirectory()
  const work = mkdtempSync('.potty-dev/rust-notices-')
  t.after(() => rmSync(work, { recursive: true }))
  const src = join(work, 'source')
  mkdirSync(src)
  writeFileSync(join(src, 'LICENSE-MIT'), 'fixture', { mode: 0o444 })
  for (const record of [
    { source: 'local', manifest: 'Cargo.toml' },
    {
      source: 'local',
      manifest: 'zoneinfo/Cargo.toml',
      workspaceNotices: true,
    },
  ]) {
    const files = copyNotices({ src }, work, record)
    assert.deepEqual(files, ['notices/local/LICENSE-MIT'])
    assert.equal(readFileSync(join(work, files[0]!), 'utf8'), 'fixture')
  }
})

test('Connect only the verified Node image and exact temporal sources from the companion kit', () => {
  const output = '/nix/store/' + 'a'.repeat(32) + '-temporal_capi-0.2.6'
  const src = '/nix/store/' + 'b'.repeat(32) + '-source'
  const vendor = '/nix/store/' + 'c'.repeat(32) + '-vendor'
  const index = { output, src, vendor, version: root.version }
  const image = { bytes: 42, sha256: checksum }
  const name = 'temporal_capi-0.2.6'
  const layers = {
    images: { node: { ...image, paths: [{ output, name }] } },
    packages: [{ name, outputs: [output], sources: [src, vendor] }],
    inputs: [src, vendor].map((input) => ({
      input,
      file: 'inputs/' + input.split('/').pop() + '.tar.gz',
    })),
  }
  assert.deepEqual(layerBinding(index, image, layers), layers.inputs)
  assert.throws(() => layerBinding(index, { ...image, bytes: 21 }, layers))
  assert.throws(() => layerBinding(index, { ...image, sha256: 'x' }, layers))
  assert.throws(() => layerBinding({ ...index, src: vendor }, image, layers))
  assert.throws(() => layerBinding({ ...index, output: src }, image, layers))
  layers.inputs[1]!.file = '../wrong.tar.gz'
  assert.throws(() => layerBinding(index, image, layers))
})
