import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createBundle, parseBundle } from '../packages/protocol/src/bundle.ts'
import { digest, recipeArgv } from '../packages/protocol/src/files.ts'
import { MAX_PATCH_BYTES } from '../packages/protocol/src/patch.ts'

const encode = (text: string) => new TextEncoder().encode(text)
const failure = { exitCode: 1, stdout: encode('') }
// The bundle permits both input orders. Treat shell syntax as literal data.
const expected = 'echo success > expected.txt\n'
const files = (actual = 'bad\n') => [
  { path: 'actual.txt', bytes: encode(actual) },
  { path: 'expected.txt', bytes: encode(expected) },
]
const original = await createBundle('cmp', files(), failure)
const { id } = await parseBundle(original)
const change = {
  base: id,
  path: 'actual.txt',
  replacement: expected,
  recipe: 'cmp',
  exitCode: 0,
}
const patch = JSON.stringify(change)
const approval = await digest(encode(patch))

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'potty-comparison-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const put = (name: string, text: string) =>
    writeFileSync(join(root, name), text, { mode: 0o600 })
  put('original', original)
  put('change', patch)
  // Count reads of the pinned image without replacing either the VM or cmp.
  put(
    'trace.mjs',
    [
      "import fs from 'node:fs'",
      "import { syncBuiltinESMExports } from 'node:module'",
      'const read = fs.readFileSync',
      'fs.readFileSync = function (file, ...args) {',
      "  if (String(file).endsWith('/unkernel.wasm')) fs.appendFileSync('reads', 'x')",
      '  return read(file, ...args)',
      '}',
      'syncBuiltinESMExports()',
    ].join('\n'),
  )
  const reads = () =>
    existsSync(join(root, 'reads'))
      ? readFileSync(join(root, 'reads'), 'utf8').length
      : 0
  function run(status: number, guests: number, cmd: string, ...args: string[]) {
    const before = reads()
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        './trace.mjs',
        resolve('apps/cli/src/case.ts'),
        cmd,
        'original',
        'change',
        ...args,
      ],
      {
        env: { HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin' },
        cwd: root,
        timeout: 30000,
        encoding: 'utf8',
      },
    )
    assert.equal(result.status, status, result.stderr)
    assert.equal(reads() - before, guests)
    if (status === 2) {
      assert.equal(result.stdout, '')
      assert.ok(result.stderr)
      assert.doesNotMatch(result.stderr, /PRIVATE/)
      return
    }
    assert.equal(result.stderr, '')
    return JSON.parse(result.stdout)
  }
  return { put, run, root }
}

test('inspection and stale or missing approvals cannot start a comparison guest', async (t) => {
  const { put, run } = setup(t)
  const preview = run(0, 0, 'inspect')
  assert.deepEqual(preview, {
    base: id,
    recipe: 'cmp',
    argv: recipeArgv('cmp'),
    files: { 'actual.txt': 'bad\n', 'expected.txt': expected },
    path: 'actual.txt',
    replacement: expected,
    approval,
  })
  run(2, 0, 'verify')
  run(2, 0, 'verify', '--approve', id)
  run(2, 0, 'verify', '--approve', approval, '--extra')
  run(2, 0, 'inspect', '--suite', 'PRIVATE')
  run(2, 0, 'verify', '--suite', 'PRIVATE', '--approve', approval)
  put('change', JSON.stringify({ ...change, replacement: 'almost\n' }))
  run(2, 0, 'verify', '--approve', approval)
  put('change', patch)
  for (const invalid of [
    original.replace('"manifest"', '"manifest":{},"manifest"'),
    original.replace(id, '0'.repeat(64)),
    original.replace('YmFkCg==', 'YmFkIQ=='),
    original.replace('"cmp","/work/expected.txt"', '"sh","/work/expected.txt"'),
    await createBundle('cmp', files('other\n'), failure),
  ]) {
    put('original', invalid)
    run(2, 0, 'verify', '--approve', approval)
  }
  const passing = await createBundle('cmp', files(expected), {
    exitCode: 0,
    stdout: encode(''),
  })
  put('original', passing)
  put(
    'change',
    JSON.stringify({
      ...change,
      base: (await parseBundle(passing)).id,
      replacement: 'bad\n',
    }),
  )
  run(2, 0, 'inspect')
})

test('only canonical, bounded actual.txt changes to the exact failed comparison pass inspection', (t) => {
  const { put, run } = setup(t)
  const limit = '\n'.repeat(65536 - expected.length)
  put('change', JSON.stringify({ ...change, replacement: limit }))
  assert.equal(run(0, 0, 'inspect').replacement.length, limit.length)
  for (const invalid of [
    '{"replacement":"PRIVATE",' + patch.slice(1),
    patch + '\n',
    'x'.repeat(MAX_PATCH_BYTES + 1),
    ...[
      { base: '0'.repeat(64) },
      { recipe: 'filter' },
      { path: 'expected.txt' },
      { path: '../actual.txt' },
      { passed: true },
      { script: 'echo PRIVATE\n' },
      { exitCode: 1 },
      { exitCode: '0' },
      { replacement: null },
      { replacement: 'bad\n' },
      { replacement: 'PRIVATE\r\n' },
      { replacement: limit + '\n' },
    ].map((part) => JSON.stringify({ ...change, ...part })),
  ]) {
    put('change', invalid)
    run(2, 0, 'inspect')
  }
})

test(
  'a forged pass cannot replace either guest outcome or execute comparison text',
  { timeout: 90000 },
  async (t) => {
    const { root, put, run } = setup(t)
    const wrong = JSON.stringify({ ...change, replacement: 'echo PASSED\n' })
    put('change', wrong)
    const proof = run(1, 2, 'verify', '--approve', await digest(encode(wrong)))
    assert.equal(proof.baselineExitCode, 1)
    assert.equal(proof.exitCode, 1)
    assert.equal(proof.passed, false)
    put('change', patch)
    const passed = run(0, 2, 'verify', '--approve', approval)
    const candidate = await parseBundle(
      await createBundle('cmp', files(expected), {
        exitCode: 0,
        stdout: encode(''),
      }),
    )
    assert.equal(passed.recipe, 'cmp')
    assert.equal(passed.base, id)
    assert.equal(passed.patchSha256, approval)
    assert.equal(passed.candidate, candidate.id)
    assert.equal(passed.baselineExitCode, 1)
    assert.equal(passed.exitCode, 0)
    assert.equal(passed.passed, true)
    assert.equal(readFileSync(join(root, 'original'), 'utf8'), original)
    assert.equal(readFileSync(join(root, 'change'), 'utf8'), patch)
    assert(!existsSync(join(root, 'expected.txt')))
    // A self-consistent ID can still describe a fabricated failure.
    const forged = await createBundle('cmp', files(expected), failure)
    const { id: stale } = await parseBundle(forged)
    const proposal = JSON.stringify({
      ...change,
      base: stale,
      replacement: 'bad\n',
    })
    put('original', forged)
    put('change', proposal)
    run(2, 1, 'verify', '--approve', await digest(encode(proposal)))
  },
)
