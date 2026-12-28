import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadWasm } from '../../../dist/runtime/packages/sidecar/vt.mjs'
import type { CreateTerminal } from '../src/types.ts'

const createTerminal: CreateTerminal = (
  await loadWasm(process.env.POTTY_VT_WASM)
).createTerminal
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
