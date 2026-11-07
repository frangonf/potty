import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
const { keyBytes } = createRequire(import.meta.url)(
  '../packages/client-core/terminal.cjs',
)
test('basic shell keys encode controls and leave text composition and app shortcuts alone', () => {
  for (const [key, expected] of [
    ['Enter', '\r'],
    ['Backspace', '\x7f'],
    ['Tab', '\t'],
    ['ArrowUp', '\x1b[A'],
    ['ArrowLeft', '\x1b[D'],
  ])
    assert.equal(keyBytes({ key }), expected)
  assert.equal(keyBytes({ key: 'c', ctrlKey: true }), '\x03')
  assert.equal(keyBytes({ key: 'd', ctrlKey: true }), '\x04')
  assert.equal(keyBytes({ key: 'c', metaKey: true }), null)
  assert.equal(keyBytes({ key: '界' }), null)
  assert.equal(keyBytes({ key: 'Enter', isComposing: true }), null)
})
