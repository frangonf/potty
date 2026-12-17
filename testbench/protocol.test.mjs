import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
const { validateSnapshot, validateRequest, lineReader } = createRequire(
  import.meta.url,
)('../dist/runtime/packages/protocol/wire.cjs')

test('spawn accepts a bounded shell profile but never client-supplied environment or arguments', () => {
  assert.doesNotThrow(() =>
    validateRequest({
      type: 'spawn',
      cols: 80,
      rows: 24,
      profile: { mode: 'user', executable: '/path with spaces/bash' },
    }),
  )
  assert.doesNotThrow(() =>
    validateRequest({
      type: 'spawn',
      cols: 80,
      rows: 24,
      profile: { mode: 'clean' },
    }),
  )
  for (const profile of [
    null,
    [],
    {},
    { mode: 'typo' },
    { mode: 'clean', executable: '/bin/sh' },
    { mode: 'user', executable: 'bash' },
    { mode: 'user', executable: '/bin/sh\u0000' },
    { mode: 'user', executable: '/' + 'x'.repeat(4096) },
    { mode: 'user', args: ['-c', 'bad'] },
    { mode: 'user', env: { HOME: '/private' } },
  ])
    assert.throws(
      () => validateRequest({ type: 'spawn', cols: 80, rows: 24, profile }),
      /profile|shell/i,
    )
  assert.throws(
    () =>
      validateRequest({
        type: 'spawn',
        cols: 80,
        rows: 24,
        env: { HOME: '/private' },
      }),
    /request/i,
  )
})

test('untrusted snapshots reject malformed render fields before reaching the canvas', () => {
  const valid = {
    cols: 2,
    rows: 2,
    cursorRow: 0,
    cursorCol: 1,
    cursorVisible: true,
    isAltScreen: false,
    visibleLines: [{ row: 0, text: '界' }],
    cells: [
      {
        row: 0,
        col: 0,
        text: '界',
        width: 2,
        foreground: '#00ff00',
        bold: true,
      },
    ],
  }
  assert.doesNotThrow(() => validateSnapshot(valid))
  for (const change of [
    { cols: 241 },
    { rows: 0 },
    { visibleLines: null },
    { visibleLines: [{ row: 0, text: {} }] },
    { cursorRow: 2 },
    { cursorCol: -1 },
    { cursorVisible: 'true' },
    { cells: [{ row: 2, col: 0, text: 'x', width: 1 }] },
    { cells: [{ row: 0, col: 0, text: {}, width: 1 }] },
    { cells: [{ row: 0, col: 0, text: 'x', width: 100 }] },
    { cells: [{ row: 0, col: 0, text: 'x', width: 1, bold: 'yes' }] },
  ])
    assert.throws(() => validateSnapshot({ ...valid, ...change }), /snapshot/i)
})

test('framing handles split UTF-8 and coalesced frames while enforcing a per-frame byte bound', () => {
  const received = []
  const reader = lineReader(11, (m) => received.push(m))
  const encoded = new TextEncoder().encode('{"x":"界"}\n{"x":"ok"}\n')
  reader.write(encoded.subarray(0, 7))
  reader.write(encoded.subarray(7, 8))
  reader.write(encoded.subarray(8))
  reader.end()
  assert.deepEqual(received, [{ x: '界' }, { x: 'ok' }])
  assert.throws(
    () =>
      lineReader(11, () => {}).write(
        new TextEncoder().encode('{"x":"界界"}\n'),
      ),
    /limit/,
  )
  assert.throws(
    () => lineReader(11, () => {}).write(new Uint8Array([255])),
    /encoded|encoding/i,
  )
  const partial = lineReader(11, () => {})
  partial.write(new TextEncoder().encode('{"x":'))
  assert.throws(() => partial.end(), /Truncated/)
})

test('tasks require an absolute executable and bounded literal arguments', () => {
  const spawn = { type: 'spawn', cols: 80, rows: 24 }
  validateRequest({ ...spawn, argv: ['/usr/bin/printf', '%s', 'hello world'] })
  for (const argv of [
    [],
    ['relative'],
    ['/bin/sh', 2],
    ['/bin/sh', '\0'],
    ['/bin/sh', 'a'.repeat(17000)],
  ])
    assert.throws(() => validateRequest({ ...spawn, argv }))
})
