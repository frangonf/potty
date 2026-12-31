import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isEvent } from '../dist/runtime/packages/session/replies.mjs'
import runtime from '../dist/runtime/packages/protocol/wire.cjs'
import type { Cell, Snapshot } from '../packages/protocol/src/index.ts'

const wire: typeof import('../packages/protocol/src/wire.ts').default = runtime
const line = { row: 0, text: 'aa' }
const cell: Cell = { row: 0, col: 0, text: 'a', width: 1 }
const frame: Snapshot = {
  cols: 2,
  rows: 2,
  cursorRow: 0,
  cursorCol: 0,
  cursorVisible: true,
  isAltScreen: false,
  mouseTracking: false,
  visibleLines: [line, { ...line, row: 1 }],
  cells: [
    cell,
    { ...cell, col: 1 },
    { ...cell, row: 1 },
    { ...cell, row: 1, col: 1 },
  ],
}

test('a full snapshot fits exactly and every visible line is checked', () => {
  wire.validateSnapshot(frame)
  for (const change of [
    { mouseTracking: 1 },
    { isAltScreen: null },
    { visibleLines: [line, { ...line, row: 2 }] },
    { visibleLines: [...frame.visibleLines, line] },
    { cells: [...frame.cells, cell] },
  ])
    assert.throws(() => wire.validateSnapshot({ ...frame, ...change }), {
      name: 'Error',
    })
})

function withCellField(field: string, value: unknown) {
  return { ...frame, cells: [{ ...cell, [field]: value }] }
}

test('each optional cell style requires a boolean', () => {
  for (const flag of [
    'bold',
    'italic',
    'underline',
    'faint',
    'inverse',
    'invisible',
    'strikethrough',
  ]) {
    wire.validateSnapshot(withCellField(flag, true))
    wire.validateSnapshot(withCellField(flag, false))
    assert.throws(
      () => wire.validateSnapshot(withCellField(flag, 'yes')),
      { name: 'Error' },
      flag,
    )
  }
})

test('foreground and background require a complete six-digit hex color', () => {
  for (const field of ['foreground', 'background']) {
    wire.validateSnapshot(withCellField(field, '#00aaFF'))
    for (const value of ['#fff', '!#00aaFF', '#00aaFF!', ['#00aaFF']])
      assert.throws(
        () => wire.validateSnapshot(withCellField(field, value)),
        { name: 'Error', message: /color/ },
        field,
      )
  }
})

test('worker snapshots admit only bounded and consistent command metadata', () => {
  const done = {
    ordinal: 1,
    startedAt: 10,
    endedAt: 12,
    outcome: 'succeeded',
    exitCode: 0,
  }
  const running = {
    ordinal: 2,
    startedAt: 12,
    endedAt: null,
    outcome: 'running',
    exitCode: null,
  }
  const event = (commands: unknown) => ({
    type: 'snapshot',
    sessionId: 'test',
    sequence: 1,
    snapshot: { ...frame, commands },
  })
  for (const commands of [
    [done, running],
    [{ ...running, outcome: 'interrupted', ordinal: 1 }, running],
    [{ ...done, startedAt: 0, endedAt: 0 }],
    [
      {
        ...done,
        ordinal: Number.MAX_SAFE_INTEGER,
        startedAt: Number.MAX_SAFE_INTEGER,
        endedAt: Number.MAX_SAFE_INTEGER,
      },
    ],
    [{ ...done, outcome: 'failed', exitCode: -2147483648 }],
    [{ ...done, outcome: 'failed', exitCode: 2147483647 }],
    [{ ...done, outcome: 'unknown', exitCode: null }],
    [{ ...running, outcome: 'interrupted' }],
    Array.from({ length: 16 }, (_, i) => ({ ...done, ordinal: i + 1 })),
  ]) {
    wire.validateSnapshot(event(commands).snapshot)
    assert.equal(isEvent(event(commands)), true)
  }
  for (const commands of [
    'secret',
    [null],
    Array(2),
    Object.assign([done], { commandLine: 'secret' }),
    [done, done],
    [running, { ...done, ordinal: 3 }],
    [running, done],
    [{ ...running, endedAt: running.startedAt }],
    [{ ...running, exitCode: 0 }],
    [{ ...running, outcome: 'interrupted', endedAt: running.startedAt }],
    [{ ...running, outcome: 'interrupted', exitCode: 1 }],
    Array.from({ length: 17 }, (_, i) => ({ ...done, ordinal: i + 1 })),
    ...[
      { ordinal: 0 },
      { ordinal: 1.5 },
      { ordinal: 2 ** 53 },
      { startedAt: -1 },
      { startedAt: NaN },
      { endedAt: 9 },
      { endedAt: Infinity },
      { endedAt: null },
      { exitCode: 1 },
      { exitCode: null },
      { outcome: 'failed', exitCode: null },
      { outcome: 'unknown', exitCode: 1 },
      { outcome: 'failed' },
      { outcome: 'failed', exitCode: 2147483648 },
      { outcome: 'failed', exitCode: -2147483649 },
      { outcome: 'failed', exitCode: 0.1 },
      { outcome: 'unknown' },
      { outcome: 'running' },
      { outcome: 'interrupted' },
      { outcome: 'exit' },
      { commandLine: 'secret' },
      { cwd: 'secret' },
      { error: 'secret' },
    ].map((fields) => [{ ...done, ...fields }]),
  ]) {
    assert.throws(
      () => wire.validateSnapshot(event(commands).snapshot),
      /command/i,
    )
    assert.equal(isEvent(event(commands)), false)
  }
})
