import assert from 'node:assert/strict'
import { test } from 'node:test'
import { firstMismatch } from '../dist/runtime/packages/protocol/comparison.mjs'

test('the first mismatch locates the actual differing line and distinguishes absent bytes, empty lines and a missing final LF', () => {
  const compare = (a: string, b: string) =>
    firstMismatch(Buffer.from(a), Buffer.from(b))
  assert.equal(compare('a\nb', 'a\nb'), undefined)
  assert.deepEqual(compare('a\nretry\nc', 'a\n\nc'), {
    line: 2,
    expected: 'retry\n',
    actual: '\n',
  })
  assert.deepEqual(compare('x\n', 'x'), {
    line: 1,
    expected: 'x\n',
    actual: 'x',
  })
  assert.deepEqual(compare('a\n', 'a\n\n'), {
    line: 2,
    expected: null,
    actual: '\n',
  })
  assert.deepEqual(firstMismatch(Uint8Array.of(0xff), Uint8Array.of(0xfe)), {
    line: 1,
    expected: 'ÿ',
    actual: 'þ',
  })
})
