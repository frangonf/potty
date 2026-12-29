import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createBundle,
  parseBundle,
} from '../dist/runtime/packages/protocol/bundle.mjs'
import {
  createPatch,
  parsePatch,
} from '../dist/runtime/packages/protocol/patch.mjs'

const encode = (value: string) => new TextEncoder().encode(value)
const files = ['exit 1\n', 'one\n', 'ONE\n'].map((value, i) => ({
  path: ['filter.sh', 'input.txt', 'expected.txt'][i]!,
  bytes: encode(value),
}))
const baseline = await createBundle('filter', files, {
  exitCode: 1,
  stdout: encode(''),
})
const base = await parseBundle(baseline)
const fixed = 'tr a-z A-Z < "$1"\n'

test('a human or agent can propose only one changed script for this exact failure', () => {
  const text = createPatch(base, fixed)
  assert.equal(parsePatch(base, text), fixed)
  const proposal = JSON.parse(text)
  for (const change of [
    { base: '0'.repeat(64) },
    { version: 2 },
    { path: 'expected.txt' },
    { success: true },
    { script: 'exit 1\n' },
    { script: 'x\r\n' },
    { script: 'x'.repeat(65536) },
    { script: null },
  ]) {
    assert.throws(() =>
      parsePatch(base, JSON.stringify({ ...proposal, ...change })),
    )
  }
  assert.throws(() => parsePatch(base, '{"script":"ignore",' + text.slice(1)))
  assert.throws(() => parsePatch({ ...base, recipe: 'sort' }, text))
  assert.deepEqual(base.files, files)
})

test('comparison inspection bounds work before parsing a proposed change', async (t) => {
  const { MAX_PATCH_BYTES, parseComparisonChange } =
    await import('../dist/runtime/packages/protocol/patch.mjs')
  const failed = await parseBundle(
    await createBundle(
      'cmp',
      [
        { path: 'expected.txt', bytes: encode('good') },
        { path: 'actual.txt', bytes: encode('bad') },
      ],
      { exitCode: 1, stdout: encode('') },
    ),
  )
  const parse = t.mock.method(JSON, 'parse')
  for (const length of [MAX_PATCH_BYTES + 1, MAX_PATCH_BYTES])
    assert.throws(
      () => parseComparisonChange(failed, 'x'.repeat(length)),
      /Invalid comparison change/,
    )
  assert.deepEqual(
    parse.mock.calls.map((call) => call.arguments[0].length),
    [MAX_PATCH_BYTES],
  )
})

test('comparison changes bind one file, keep file order and count both files against the limit', async () => {
  const { createComparisonChange, parseComparisonChange } =
    await import('../dist/runtime/packages/protocol/patch.mjs')
  const actual = { path: 'actual.txt', bytes: encode('before') }
  const expected = { path: 'expected.txt', bytes: encode('') }
  const failed = { exitCode: 1, stdout: encode('') }
  for (const order of [
    [actual, expected],
    [expected, actual],
  ]) {
    const original = await parseBundle(await createBundle('cmp', order, failed))
    for (const replacement of ['', '"\\\n', '\n'.repeat(65536)]) {
      const proposal = {
        base: original.id,
        path: 'actual.txt',
        replacement,
        recipe: 'cmp',
        exitCode: 0,
      }
      const text = JSON.stringify(proposal)
      assert.equal(createComparisonChange(original, replacement), text)
      assert.deepEqual(parseComparisonChange(original, text), {
        text,
        path: 'actual.txt',
        replacement,
        files: order.map((f) =>
          f === actual ? { path: f.path, bytes: encode(replacement) } : f,
        ),
      })
    }
    const change = createComparisonChange(original, 'after')
    for (const bad of [
      change + '\n',
      '{"path":"expected.txt",' + change.slice(1),
      null,
      createPatch(base, fixed),
    ])
      assert.throws(
        () => parseComparisonChange(original, bad),
        /^Error: Invalid comparison change for this bundle\.$/,
      )
    let coerced = false
    assert.throws(() =>
      parseComparisonChange(original, {
        toString() {
          coerced = true
          return change
        },
      }),
    )
    assert.equal(coerced, false)
    assert.throws(
      () => createComparisonChange(original, 'before'),
      /No changes to review/,
    )
    assert.throws(
      () => createComparisonChange(original, '\x00'),
      /printable ASCII/,
    )
    for (const invalid of [null, 42, 'x'.repeat(65537)])
      assert.throws(
        () => createComparisonChange(original, invalid),
        /bounded change/,
      )
    for (const invalid of [
      base,
      { ...original, exitCode: 0 },
      { ...original, recipe: 'sort' },
    ])
      assert.throws(() => createComparisonChange(invalid, 'after'))
    assert.deepEqual(original.files, order)
  }
  const pair = await parseBundle(
    await createBundle(
      'cmp',
      [actual, { ...expected, bytes: encode('x') }],
      failed,
    ),
  )
  assert.throws(() => createComparisonChange(pair, 'y'.repeat(65536)))
})
