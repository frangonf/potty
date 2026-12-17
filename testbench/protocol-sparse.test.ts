import assert from 'node:assert/strict'
import { test } from 'node:test'
import runtime from '../dist/runtime/packages/protocol/wire.cjs'

const wire: typeof import('../packages/protocol/src/wire.ts').default = runtime

// SDK calls can carry array holes. JSON converts the same holes to null.
test('task validation rejects a missing argument before and after serialization', () => {
  const argv = ['/bin/true']
  argv.length = 2
  for (const value of [argv, JSON.parse(JSON.stringify(argv))])
    assert.throws(() => wire.validateArgv(value), /Invalid task arguments/)
})

test('snapshot validation rejects a missing visible line before and after serialization', () => {
  const frame = {
    cols: 2,
    rows: 2,
    cursorCol: 0,
    cursorRow: 0,
    cursorVisible: true,
    isAltScreen: false,
    cells: [],
    visibleLines: new Array(1),
  }
  for (const value of [frame, JSON.parse(JSON.stringify(frame))])
    assert.throws(() => wire.validateSnapshot(value), /Invalid snapshot/)
})
