import { test } from 'node:test'
import assert from 'node:assert/strict'
import { unreviewed } from '../packaging/licenses.mjs'

const entry = (name) => ({ name, versions: ['1.0.0'] })
test('permissive licenses pass and copyleft needs a per-package review', () => {
  assert.deepEqual(
    unreviewed({
      MIT: [entry('a')],
      'MIT AND GPL-2.0-only': [entry('unkernel')],
    }),
    [],
  )
  assert.deepEqual(
    unreviewed({
      'MIT AND GPL-2.0-only': [entry('other')],
      'AGPL-3.0': [entry('unkernel')],
      Unknown: [entry('constructor')],
    }),
    [
      'other@1.0.0: MIT AND GPL-2.0-only',
      'unkernel@1.0.0: AGPL-3.0',
      'constructor@1.0.0: Unknown',
    ],
  )
})
