import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBundle, parseBundle } from '../packages/protocol/src/bundle.ts'
import {
  recipeArgv,
  recipePaths,
  runtimeFiles,
  validateRecipe,
  filterPasses,
} from '../packages/protocol/src/files.ts'
import { executeRecipe } from '../dist/runtime/packages/session/work-files.mjs'

const encode = (value: string) => new TextEncoder().encode(value)
const files = ['cut -d " " -f2 "$1"\n', 'one  two\n', 'two\n'].map(
  (value, i) => ({
    path: ['filter.sh', 'input.txt', 'expected.txt'][i]!,
    bytes: encode(value),
  }),
)
const result = { exitCode: 0, stdout: encode('\n') }

test('the filter recipe runs the script against the input and withholds the expected result', async () => {
  validateRecipe('filter', files)
  assert.deepEqual(
    recipePaths('filter'),
    files.map((f) => f.path),
  )
  assert.deepEqual(runtimeFiles('filter', files), files.slice(0, 2))
  assert.deepEqual(recipeArgv('filter'), [
    '/bin/busybox',
    'sh',
    '/work/filter.sh',
    '/work/input.txt',
  ])
  const exec = async (...args: unknown[]) => {
    assert.deepEqual(args.slice(0, 2), [
      '/bin/busybox',
      ['sh', '/work/filter.sh', '/work/input.txt'],
    ])
    return { ...result, signal: null }
  }
  assert.deepEqual(await executeRecipe({ exec }, 'filter'), result)
  assert.equal(filterPasses(files, result), false)
  assert.equal(
    filterPasses(files, { exitCode: 7, stdout: encode('two\n') }),
    false,
  )
  assert.equal(
    filterPasses(files, { exitCode: 0, stdout: encode('two\n') }),
    true,
  )
  for (const selection of [
    files.slice(1),
    [...files].reverse(),
    [...files, { path: 'extra', bytes: encode('') }],
  ]) {
    assert.throws(() => validateRecipe('filter', selection))
  }
})

test('v3 binds the script, golden file, observed status and output without embedding stdout', async () => {
  const text = await createBundle('filter', files, result)
  const saved = await parseBundle(text)
  assert.equal(JSON.parse(text).manifest.version, 3)
  assert.deepEqual(saved.files, files)
  assert.equal(saved.recipe, 'filter')
  assert.equal(saved.exitCode, 0)
  for (const updated of [
    { ...result, exitCode: 1 },
    { ...result, stdout: encode('two\n') },
  ]) {
    const next = await parseBundle(await createBundle('filter', files, updated))
    assert.notEqual(saved.id, next.id)
  }
  for (const exitCode of [256, -1, 0.5])
    await assert.rejects(createBundle('filter', files, { ...result, exitCode }))
  await assert.rejects(parseBundle(text.replace('filter.sh', 'test.sh')))
  await assert.rejects(parseBundle(text.replace('"version":3', '"version":2')))
})
