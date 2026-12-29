import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import * as fc from 'fast-check'
import * as bundles from '../dist/runtime/packages/protocol/bundle.mjs'
import * as files from '../dist/runtime/packages/protocol/files.mjs'
import * as patches from '../dist/runtime/packages/protocol/patch.mjs'
import { generation } from './generation.ts'

const {
  createBundle,
  parseBundle,
  MAX_BUNDLE_BYTES,
}: typeof import('../packages/protocol/src/bundle.ts') = bundles
const {
  validateFiles,
  validatePaths,
  validateRecipe,
  runtimeFiles,
  filterPasses,
  GUEST_BUILD,
}: typeof import('../packages/protocol/src/files.ts') = files
const {
  withScript,
  createPatch,
  parsePatch,
  MAX_PATCH_BYTES,
}: typeof import('../packages/protocol/src/patch.ts') = patches

const ascii = fc.string({
  unit: fc.constantFrom('a', '1', ' ', '\n', '\\', '"', '~'),
  maxLength: 100,
})
const bytes = (text: string) => new TextEncoder().encode(text)
const file = (path: string, text: string) => ({ path, bytes: bytes(text) })
const hash = (data: Uint8Array | string) =>
  createHash('sha256').update(data).digest('hex')
const paths = {
  cmp: ['expected.txt', 'actual.txt'],
  sort: ['input.txt'],
  filter: ['filter.sh', 'input.txt', 'expected.txt'],
} as const

test('each recipe round-trips the exact manifest, inputs and result with one canonical encoding', () =>
  fc.assert(
    fc.property(
      fc.constantFrom('cmp', 'sort', 'filter'),
      ascii,
      ascii,
      ascii,
      fc.nat(255),
      async (recipe, a, b, c, code) => {
        const inputs = paths[recipe].map((path, i) =>
          file(path, [a, b, c][i]! + (recipe === 'sort' ? '\n' : '')),
        )
        const exitCode =
          recipe === 'sort' ? 0 : recipe === 'cmp' ? code % 2 : code
        const stdout = bytes(recipe === 'sort' ? a + '\n' : b)
        const result = { exitCode, stdout }
        const text = await createBundle(recipe, inputs, result)
        const parsed = await parseBundle(text)
        const header = {
          version: { cmp: 1, sort: 2, filter: 3 }[recipe],
          recipe,
          guest: GUEST_BUILD,
          directory: '/work',
          argv: [
            '/bin/busybox',
            recipe === 'filter' ? 'sh' : recipe,
            ...paths[recipe].slice(0, 2).map((p) => '/work/' + p),
          ],
          locale: 'C',
          network: false,
          files: inputs.map((f) => ({
            path: f.path,
            size: f.bytes.length,
            sha256: hash(f.bytes),
          })),
          exitCode,
          outputSha256: hash(recipe === 'cmp' ? '' : stdout),
        }
        const id = hash(JSON.stringify(header))
        const payload = {
          manifest: header,
          id,
          inputs: inputs.map((f) => Buffer.from(f.bytes).toString('base64')),
        }
        assert.deepEqual(parsed, {
          recipe,
          id,
          files: inputs,
          exitCode,
          outputSha256: header.outputSha256,
        })
        assert.equal(text, JSON.stringify(payload))
        assert.equal(await createBundle(recipe, parsed.files, result), text)
        const changed = [...payload.inputs]
        changed[0] = Buffer.from(a + 'changed').toString('base64')
        for (const invalid of [
          text.slice(0, -1),
          '{"id":"duplicate",' + text.slice(1),
          JSON.stringify({ ...payload, inputs: changed }),
          JSON.stringify({
            ...payload,
            manifest: { ...header, network: true },
          }),
          JSON.stringify({
            ...payload,
            inputs: [null, ...payload.inputs.slice(1)],
          }),
        ])
          await assert.rejects(
            parseBundle(invalid),
            /^Error: Invalid or incompatible Potty bundle\.$/,
          )
      },
    ),
    generation(0x62756e64, 50),
  ))

test('patches change only the reviewed script and the original expectation decides success', () =>
  fc.assert(
    fc.property(ascii, ascii, ascii, async (script, input, expected) => {
      // These are inert bytes. No guest or executable is involved.
      const original = [
        file('filter.sh', 'initial'),
        file('input.txt', input),
        file('expected.txt', expected),
      ]
      const result = { exitCode: 0, stdout: bytes(expected) }
      const base = await parseBundle(
        await createBundle('filter', original, result),
      )
      const patch = createPatch(base, script)
      assert.equal(
        patch,
        JSON.stringify({
          version: 1,
          base: base.id,
          path: 'filter.sh',
          script,
        }),
      )
      assert.equal(parsePatch(base, patch), script)
      const candidate = withScript(base, script)
      assert.deepEqual(candidate, [
        file('filter.sh', script),
        ...original.slice(1),
      ])
      assert.deepEqual(runtimeFiles('filter', candidate), candidate.slice(0, 2))
      assert.deepEqual(
        runtimeFiles('cmp', original.slice(1)),
        original.slice(1),
      )
      assert.equal(filterPasses(candidate, result), true)
      assert.equal(filterPasses(candidate, { ...result, exitCode: 1 }), false)
      for (const text of [
        expected + 'x',
        expected.slice(1),
        expected.replace(/^./s, (ch) => (ch === 'x' ? 'a' : 'x')),
      ]) {
        if (text !== expected)
          assert.equal(
            filterPasses(candidate, { ...result, stdout: bytes(text) }),
            false,
          )
      }
      const foreign = { ...base, id: 'another' }
      assert.throws(
        () => parsePatch(foreign, patch),
        /Invalid patch for this bundle/,
      )
      assert.throws(
        () => parsePatch(base, ' ' + patch),
        /Invalid patch for this bundle/,
      )
      assert.throws(() => createPatch(base, 'initial'), /No changes/)
      assert.deepEqual(base.files, original)
    }),
    generation(0x70617463, 50),
  ))

test('relative path collisions depend on whole components and are independent of selection order', () =>
  fc.assert(
    fc.property(
      fc.array(
        fc.string({
          unit: fc.constantFrom('a', '1', 'Z', '_'),
          minLength: 1,
          maxLength: 10,
        }),
        { minLength: 1, maxLength: 6 },
      ),
      (parts) => {
        const parent = parts.join('/')
        const child = parent + '/dir/a'
        for (const pair of [
          [parent, parent],
          [parent, child],
          [child, parent],
        ]) {
          assert.throws(() => validatePaths(pair), /Duplicate or overlapping/)
          assert.throws(
            () => validateFiles(pair.map((p) => file(p, ''))),
            /Duplicate or overlapping/,
          )
        }
        for (const part of [
          '.',
          '..',
          '',
          '.hidden',
          '!',
          'x\\y',
          'x\0',
          'a'.repeat(65),
        ]) {
          assert.throws(
            () => validatePaths([parent + '/' + part]),
            /relative names/,
          )
        }
        assert.doesNotThrow(() =>
          validatePaths([parent + '2', child, parent + '/dir/b']),
        )
      },
    ),
    generation(0x70617468),
  ))

test('project files enforce count, total size, path length and depth independently', () => {
  const names = Array.from({ length: 32 }, (_, i) => 'file-' + i)
  const full = names.map((p) => file(p, 'x'.repeat(32768)))
  assert.doesNotThrow(() => validateFiles(full))
  assert.throws(() => validateFiles([...full, file('extra', '')]), /32 files/)
  assert.throws(
    () =>
      validateFiles([
        { ...full[0], bytes: bytes('x'.repeat(32769)) },
        ...full.slice(1),
      ]),
    /1 MiB/,
  )
  for (const item of [
    null,
    {},
    { path: 'file', bytes: [1] },
    { path: 'file', bytes: bytes(''), extra: false },
  ])
    assert.throws(() => validateFiles([item]), /Invalid project file/)
  const path = [
    'a'.repeat(64),
    'b'.repeat(64),
    'c'.repeat(64),
    'd'.repeat(45),
  ].join('/')
  assert.doesNotThrow(() => validatePaths([path]))
  assert.throws(() => validatePaths([path + 'x']), /Invalid project path/)
  assert.doesNotThrow(() => validatePaths([Array(8).fill('_').join('/')]))
  assert.throws(() => files.recipeArgv('other'), /Unsupported recipe/)
})

test('recipe and proposal limits count all bytes and allow the largest escaped script', async () => {
  const inputs = [
    file('filter.sh', ''),
    file('input.txt', ''),
    file('expected.txt', ''),
  ]
  const result = { exitCode: 255, stdout: bytes('') }
  const base = await parseBundle(await createBundle('filter', inputs, result))
  for (const exitCode of [-1, 1.5, 256])
    await assert.rejects(
      createBundle('filter', inputs, { ...result, exitCode }),
      /Invalid or incompatible/,
    )
  const script = '"'.repeat(65536)
  const patch = createPatch(base, script)
  assert.ok(patch.length <= MAX_PATCH_BYTES)
  assert.equal(parsePatch(base, patch), script)
  assert.throws(() => createPatch(base, script + 'a'), /bounded filter script/)
  assert.throws(
    () => createPatch({ ...base, recipe: 'cmp' }, script),
    /bounded filter script/,
  )
  for (const bad of ['\t', '\x1f', '\x7f', '界'])
    assert.throws(() => createPatch(base, bad), /printable ASCII/)
  const candidate = withScript(base, script)
  assert.throws(
    () =>
      validateRecipe('filter', [
        candidate[0],
        file('input.txt', 'a'),
        candidate[2],
      ]),
    /64 KiB/,
  )
  assert.throws(
    () => validateRecipe('filter', candidate.slice().reverse()),
    /exactly/,
  )
  const text = await createBundle('filter', candidate, result)
  assert.ok(text.length <= MAX_BUNDLE_BYTES)
  assert.deepEqual((await parseBundle(text)).files, candidate)
  await assert.rejects(
    createBundle('sort', [file('input.txt', 'abc\n')], {
      ...result,
      exitCode: 0,
    }),
    /Invalid or incompatible/,
  )
})

test('consistent digests still require valid recipe bytes, result types and digest lengths', async () => {
  const result = { exitCode: 0, stdout: bytes('') }
  const original = JSON.parse(
    await createBundle(
      'cmp',
      [file('expected.txt', 'a'), file('actual.txt', 'b')],
      result,
    ),
  )
  const filter = JSON.parse(
    await createBundle(
      'filter',
      [
        file('filter.sh', 'a'),
        file('input.txt', 'b'),
        file('expected.txt', 'c'),
      ],
      result,
    ),
  )
  async function reject(manifest: object, inputs: string[]) {
    const id = hash(JSON.stringify(manifest))
    await assert.rejects(
      parseBundle(JSON.stringify({ manifest, id, inputs })),
      /Invalid or incompatible/,
    )
  }
  await reject(
    { ...original.manifest, outputSha256: hash('unexpected') },
    original.inputs,
  )
  const digest = filter.manifest.outputSha256
  for (const outputSha256 of [[digest], 'x' + digest, digest + 'x']) {
    await reject({ ...filter.manifest, outputSha256 }, filter.inputs)
  }
  const lines = [file('expected.txt', '\r'), file('actual.txt', 'b')]
  await assert.rejects(createBundle('cmp', lines, result), /printable ASCII/)
  await reject(
    { ...original.manifest, files: await files.fileManifest(lines) },
    ['DQ==', original.inputs[1]],
  )
})

test('oversized or non-text payloads fail before JSON parsing and invalid lists before base64 decoding', async (t) => {
  const base = await parseBundle(
    await createBundle(
      'filter',
      [file('filter.sh', ''), file('input.txt', ''), file('expected.txt', '')],
      { exitCode: 0, stdout: bytes('') },
    ),
  )
  assert.throws(() => patches.createPatch(base, 42), /bounded filter script/)
  // Measure work on rejected documents without relying on elapsed time.
  const encode = t.mock.method(TextEncoder.prototype, 'encode')
  try {
    await assert.rejects(
      parseBundle('x'.repeat(MAX_BUNDLE_BYTES + 1)),
      /Invalid or incompatible/,
    )
    assert.equal(encode.mock.callCount(), 0)
  } finally {
    encode.mock.restore()
  }
  const parse = t.mock.method(JSON, 'parse')
  try {
    for (const text of [null, 'a'.repeat(128 * 1024 + 1), '界'.repeat(45000)])
      await assert.rejects(bundles.parseBundle(text), /Invalid or incompatible/)
    for (const text of [false, ['script'], 'a'.repeat(2 * 65536 + 257)])
      assert.throws(() => patches.parsePatch(base, text), /Invalid patch/)
    assert.equal(parse.mock.callCount(), 0)
    // Inputs exactly on a limit still reach the parser.
    await assert.rejects(
      parseBundle('x'.repeat(MAX_BUNDLE_BYTES)),
      /Invalid or incompatible/,
    )
    assert.throws(
      () => parsePatch(base, 'x'.repeat(MAX_PATCH_BYTES)),
      /Invalid patch/,
    )
    assert.equal(parse.mock.callCount(), 2)
  } finally {
    parse.mock.restore()
  }
  const decode = t.mock.method(globalThis, 'atob')
  for (const [inputs, records] of [
    [
      ['a', 'b', 'c', 'd'],
      [{}, {}, {}, {}],
    ],
    [['a'], []],
    [['a'], [{}, {}]],
    [[null], [{}]],
    [['a'], { 0: {}, length: 1 }],
  ]) {
    const text = JSON.stringify({ manifest: { files: records }, inputs })
    await assert.rejects(parseBundle(text), /Invalid or incompatible/)
  }
  assert.equal(decode.mock.callCount(), 0)
})

test('file and recipe validation agree across independent entry points', async () => {
  const valid = file('actual.txt', 'abc')
  await assert.rejects(files.fileManifest([valid, valid]), /overlapping/)
  assert.throws(() => validateRecipe('cmp', [valid, valid]), /overlapping/)
  assert.throws(() => validateRecipe('cmp', [valid]), /exactly/)
  assert.throws(() => validateRecipe('other', []), /Unsupported recipe/)
  assert.throws(() => validateRecipe('other', null), /Unsupported recipe/)
  assert.throws(
    () => validateRecipe('sort', [file('input.txt', 'a')]),
    /newline/,
  )
  assert.doesNotThrow(() =>
    validateRecipe('cmp', [valid, file('expected.txt', '')]),
  )
  assert.doesNotThrow(() => validatePaths(['ab', 'a']))
  assert.throws(() => validatePaths([null]), /Invalid project path/)
  assert.throws(() => validatePaths(Array(33).fill('a')), /32 files/)
  assert.throws(() => validateFiles(null), /32 files/)
  assert.throws(() => validateFiles(Array(33)), /32 files/)
  assert.throws(
    () =>
      validateFiles(Array.from({ length: 33 }, (_, i) => file(String(i), ''))),
    /32 files/,
  )
})
