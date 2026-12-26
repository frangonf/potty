import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { loadWasm } from '../../../dist/runtime/packages/sidecar/vt.mjs'
import type { CreateTerminal } from '../src/types.ts'

const createTerminal = (await loadWasm(process.env.POTTY_VT_WASM))
  .createTerminal as CreateTerminal
const size = { cols: 12, rows: 3, scrollbackLimit: 50 }

test('headless frames preserve palette colors, styled spaces and wide cell flags', (t) => {
  const term = createTerminal(size)
  t.after(() => term.dispose())
  term.feed(
    Buffer.from(
      '\x1b[31mA \x1b[0m\x1b[3CX\x1b[3;4;1;2;7;8;9;38;2;1;2;3;48;2;4;5;6m界\x1b[0m',
    ),
  )
  const frame = term.snapshot()
  assert.deepEqual(frame.cells, [
    { row: 0, col: 0, width: 1, text: 'A', foreground: '#cc6666' },
    { row: 0, col: 1, width: 1, text: ' ', foreground: '#cc6666' },
    { row: 0, col: 5, width: 1, text: 'X' },
    {
      row: 0,
      col: 6,
      width: 2,
      text: '界',
      foreground: '#010203',
      background: '#040506',
      bold: true,
      italic: true,
      underline: true,
      strikethrough: true,
      faint: true,
      inverse: true,
      invisible: true,
    },
  ])
  assert.equal(frame.cursorCol, 8)
  assert.deepEqual(term.snapshot(), frame)
})

test('spans retain cell positions across wide runs, gaps and clusters', (t) => {
  const term = createTerminal(size)
  t.after(() => term.dispose())
  term.feed(Buffer.from('界面  e\u0301👋🏽z'))
  const { cells } = term.snapshot({ includeCells: true })
  assert.deepEqual(
    cells.map(({ col, width, text }) => [col, width, text]),
    [
      [0, 2, '界'],
      [2, 2, '面'],
      [6, 1, 'e\u0301'],
      [7, 2, '👋🏽'],
      [9, 1, 'z'],
    ],
  )
})

test('replies and paste are ordered, isolated per terminal and consumed once', (t) => {
  const a = createTerminal(size)
  const b = createTerminal(size)
  t.after(() => {
    a.dispose()
    b.dispose()
  })
  a.feed(Buffer.from('\x1b[?2004h\x1b[6n'))
  assert.equal(a.paste(''), 'empty')
  assert.equal(a.paste('one\ntwo'), 'pasted')
  assert.equal(b.paste('one\ntwo'), 'refused')
  a.feed(Buffer.from('\x1b[2;3H\x1b[6n'))
  assert.deepEqual(b.readReplies(), Buffer.alloc(0))
  assert.deepEqual(
    a.readReplies(),
    Buffer.from('\x1b[1;1R\x1b[200~one\ntwo\x1b[201~\x1b[2;3R'),
  )
  assert.deepEqual(a.readReplies(), Buffer.alloc(0))
})

test('a reply overflow never exposes a partial response batch', (t) => {
  const term = createTerminal(size)
  t.after(() => term.dispose())
  assert.throws(
    () => term.feed(Buffer.from('\x1b[6n'.repeat(10923))),
    /reply limit/,
  )
  assert.throws(() => term.readReplies(), /reply limit/)
})

test('Kitty disambiguation preserves a Ctrl+digit without printable text', (t) => {
  const term = createTerminal(size)
  t.after(() => term.dispose())
  term.feed(Buffer.from('\x1b[>1u'))
  assert.deepEqual(term.encodeKey('Digit4', 2), Buffer.from('\x1b[52;5u'))
})

test('a refused paste does not consume queued replies or append partial text', (t) => {
  const term = createTerminal(size)
  t.after(() => term.dispose())
  term.feed(Buffer.from('\x1b[6n'))
  assert.equal(term.paste('echo one\recho two'), 'refused')
  term.feed(Buffer.from('\x1b[?2004h'))
  assert.equal(term.paste('a\x1b[201~b'), 'refused')
  assert.deepEqual(term.readReplies(), Buffer.from('\x1b[1;1R'))
})

test('OSC 133 metadata follows split markers without exposing shell-supplied strings', (t) => {
  const term = createTerminal(size)
  t.after(() => term.dispose())
  term.feed(Buffer.from('\x1b]7;file:///secret\x07\x1b]133;D;99\x07\x1b]133;'))
  assert.equal(term.snapshot().commands, undefined)
  term.feed(Buffer.from('C;cmdline=secret\x07'))
  const first = term.snapshot().commands?.[0]
  assert.ok(first)
  assert.ok(Number.isSafeInteger(first.startedAt))
  assert.deepEqual(first, {
    ordinal: 1,
    startedAt: first.startedAt,
    endedAt: null,
    outcome: 'running',
    exitCode: null,
  })
  term.feed(
    Buffer.from(
      '\x1b]133;C\x07\x1b]133;D;42;err=secret\x07\x1b]133;C\x07\x1b]133;D\x07',
    ),
  )
  const records = term.snapshot().commands!
  assert.deepEqual(
    records.map((c) => [c.ordinal, c.outcome, c.exitCode]),
    [
      [1, 'interrupted', null],
      [2, 'failed', 42],
      [3, 'unknown', null],
    ],
  )
  assert.equal(records[0]!.endedAt, null)
  for (const entry of records.slice(1))
    assert.ok(entry.endedAt !== null && entry.endedAt >= entry.startedAt)
  assert.equal(JSON.stringify(records).includes('secret'), false)
  assert.equal(first.outcome, 'running')
  assert.equal(term.readReplies().length, 0)
})

test('the most recent 16 commands include a running command and survive reflow', (t) => {
  const term = createTerminal(size)
  t.after(() => term.dispose())
  term.feed(
    Buffer.from('\x1b]133;C\x07\x1b]133;D;0\x07'.repeat(20) + '\x1b]133;C\x07'),
  )
  const records = term.snapshot().commands!
  assert.deepEqual(
    records.map((c) => c.ordinal),
    Array.from({ length: 16 }, (_, i) => 6 + i),
  )
  assert.equal(records[0]!.outcome, 'succeeded')
  assert.equal(records.at(-1)!.outcome, 'running')
  term.resize(8, 4)
  assert.deepEqual(term.snapshot().commands, records)
  term.feed(Buffer.from('\x1b]133;D;-1\x07'))
  assert.equal(term.snapshot().commands?.at(-1)?.exitCode, -1)
})

test('the opt-in Bash recipe reports success and failure and preserves status', (t) => {
  const recipe = String.raw`potty_run() {
  local status
  printf '\033]133;C\007' >&2
  "$@"
  status=$?
  printf '\033]133;D;%d\007' "$status" >&2
  return "$status"
}`
  assert.ok(
    readFileSync(
      new URL('../../../docs/commands.md', import.meta.url),
      'utf8',
    ).includes(recipe),
  )
  const result = spawnSync('/bin/bash', ['--noprofile', '--norc'], {
    env: { HOME: '/nonexistent', PATH: '/usr/bin:/bin' },
    input: recipe + '\npotty_run true\npotty_run false\n',
  })
  assert.equal(result.status, 1)
  const term = createTerminal(size)
  t.after(() => term.dispose())
  term.feed(result.stderr)
  assert.deepEqual(
    term.snapshot().commands?.map((c) => c.exitCode),
    [0, 1],
  )
})
