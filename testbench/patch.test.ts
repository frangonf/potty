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
