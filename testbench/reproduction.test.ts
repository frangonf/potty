import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import * as bundles from '../dist/runtime/packages/protocol/bundle.mjs'
import * as files from '../dist/runtime/packages/protocol/files.mjs'
const {
  createBundle,
  parseBundle,
  MAX_BUNDLE_BYTES,
}: typeof import('../packages/protocol/src/bundle.ts') = bundles
const {
  GUEST_BUILD,
  validatePaths,
  validateFiles,
  validateRecipe,
}: typeof import('../packages/protocol/src/files.ts') = files
const encode = (text: string) => new TextEncoder().encode(text)
const cmp = () => [
  { path: 'expected.txt', bytes: encode('good') },
  { path: 'actual.txt', bytes: encode('bad') },
]
const result = { exitCode: 1, stdout: encode('private output') }

test('the offline image matches the pinned guest build', () => {
  const wasm = readFileSync(
    new URL('../node_modules/unkernel/dist/unkernel.wasm', import.meta.url),
  )
  assert.equal(createHash('sha256').update(wasm).digest('hex'), GUEST_BUILD)
})

test('work files reject traversal, aliases, metadata, sparse lists and unbounded input', () => {
  for (const path of [
    '.',
    '..',
    'a//file',
    '/root',
    'a/../b',
    'file/',
    'b\\c',
    'b\n',
    '.env',
    'a/.ssh/x',
    'a b',
    'a'.repeat(65),
    'd/'.repeat(8) + 'name',
  ]) {
    assert.throws(() => validatePaths([path]), path)
  }
  for (const paths of [
    ['a', 'a'],
    ['a', 'a/b'],
    ['a/b', 'a'],
    new Array(3),
    Array.from({ length: 33 }, (_, n) => String(n)),
  ])
    assert.throws(() => validatePaths(paths))
  assert.doesNotThrow(() =>
    validateFiles([{ path: 'dir/file.bin', bytes: new Uint8Array(1024 ** 2) }]),
  )
  assert.throws(() =>
    validateFiles([{ path: 'x', bytes: new Uint8Array(1024 ** 2) }, ...cmp()]),
  )
  assert.throws(() => validateFiles([{ path: 'x', bytes: [], type: 'link' }]))
  assert.throws(() =>
    validateFiles([{ path: 'x', bytes: encode(''), link: 'elsewhere' }]),
  )
})

test('capture rejects unselected metadata before copying a comparison', async () => {
  const [expected, actual] = cmp()
  for (const input of [
    { ...actual!, link: 'extra' },
    Object.assign(() => {}, actual!),
  ]) {
    // Copying only path and bytes first would silently accept both inputs.
    assert.throws(
      () => validateFiles([expected!, input]),
      /Invalid project file/,
    )
    await assert.rejects(
      createBundle('cmp', [expected!, input], result),
      /Invalid project file/,
    )
  }
})

test('a saved case describes the exact pre-run bytes and discards transcript text', async () => {
  const inputs = cmp()
  const capture = createBundle('cmp', inputs, result)
  inputs[0]!.bytes.fill(0)
  const text = await capture
  assert.ok(!text.includes('private output'))
  const saved = await parseBundle(text)
  assert.deepEqual(saved.files, cmp())
  assert.equal(saved.exitCode, 1)
  assert.equal(saved.recipe, 'cmp')
  assert.match(saved.id, /^[0-9a-f]{64}$/)
  assert.equal(text, await createBundle('cmp', cmp(), result))
  assert.equal(
    (
      await parseBundle(
        await createBundle('cmp', cmp(), { ...result, exitCode: 0 }),
      )
    ).exitCode,
    0,
  )
  await assert.rejects(createBundle('cmp', cmp(), { ...result, exitCode: 2 }))
})

test('malformed or unsupported cases fail inspection even with valid file bytes', async () => {
  const text = await createBundle('cmp', cmp(), result)
  const original = JSON.parse(text)
  const m = original.manifest
  for (const patch of [
    { version: 9 },
    { guest: '0'.repeat(64) },
    { argv: ['/bin/sh'] },
    { directory: '/' },
    { files: [m.files[0], m.files[0]] },
    { network: true },
    { recipe: 'evil' },
    { exitCode: 0 },
  ]) {
    await assert.rejects(
      parseBundle(
        JSON.stringify({ ...original, manifest: { ...m, ...patch } }),
      ),
    )
  }
  for (const invalid of [
    'null',
    '[]',
    '{"manifest":null,' + text.slice(1),
    text.replace('Z29vZA==', 'QkFECg=='),
    JSON.stringify({ ...original, extra: true }),
    ' '.repeat(MAX_BUNDLE_BYTES + 1),
  ])
    await assert.rejects(parseBundle(invalid))
})

test('the portable sort recipe requires bounded, LF-terminated ASCII and stores an output digest', async () => {
  const inputs = [{ path: 'input.txt', bytes: encode('z\na\n') }]
  const stdout = encode('a\nz\n')
  const bundle = await parseBundle(
    await createBundle('sort', inputs, { exitCode: 0, stdout }),
  )
  assert.equal(
    bundle.outputSha256,
    createHash('sha256').update(stdout).digest('hex'),
  )
  for (const text of [
    'unterminated',
    'a\r\n',
    'é\n',
    '\0\n',
    'a'.repeat(65536) + '\n',
  ])
    assert.throws(() =>
      validateRecipe('sort', [{ path: 'input.txt', bytes: encode(text) }]),
    )
  assert.throws(() => validateRecipe('sort', cmp()))
  assert.throws(() => validateRecipe('cmp', [...cmp(), ...inputs]))
  assert.throws(() => validateRecipe('cmd', inputs))
  await assert.rejects(createBundle('sort', inputs, { exitCode: 1, stdout }))
})
