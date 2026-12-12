import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTerminal } from '@coder/libghostty-vt-node'

import { displayCases } from './engine-contract.mjs'

displayCases('Native Ghostty', createTerminal)

test('native beta.7 API inventory flags changes that require rechecking input support', (t) => {
  const term = createTerminal({ cols: 40, rows: 6, scrollbackLimit: 0 })
  t.after(() => term.dispose())
  // This inventory is not a passing key, paste or reply test.
  const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(term)).sort()
  assert.deepEqual(methods, [
    'constructor',
    'dispose',
    'encodeMouse',
    'feed',
    'formatHtml',
    'formatPlain',
    'getVisibleText',
    'resize',
    'snapshot',
  ])
})
