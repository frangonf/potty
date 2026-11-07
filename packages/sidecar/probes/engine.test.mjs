import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTerminal } from '@coder/libghostty-vt-node'

test('Ghostty preserves UTF-8 and styled cells across one-byte output chunks', (t) => {
  const terminal = createTerminal({ cols: 16, rows: 3, scrollbackLimit: 0 })
  t.after(() => terminal.dispose())
  for (const byte of Buffer.from('\x1b[1mAé界\x1b[0m'))
    terminal.feed(Buffer.from([byte]))
  const snapshot = terminal.snapshot({ includeCells: true })
  assert.equal(snapshot.visibleLines[0].text.trimEnd(), 'Aé界')
  assert.equal(snapshot.cursorRow, 0)
  assert.equal(snapshot.cursorCol, 4)
  const wide = snapshot.cells.find((cell) => cell.row === 0 && cell.col === 2)
  assert.equal(wide.text, '界')
  assert.equal(wide.width, 2)
  assert.equal(wide.bold, true)
})

test('resizing preserves content and enables cursor addressing in the enlarged grid', (t) => {
  const terminal = createTerminal({ cols: 8, rows: 2, scrollbackLimit: 0 })
  t.after(() => terminal.dispose())
  terminal.feed('hello')
  terminal.resize(12, 4)
  terminal.feed('\x1b[4;12HZ')
  const snapshot = terminal.snapshot({ includeCells: true })
  assert.equal(snapshot.cols, 12)
  assert.equal(snapshot.rows, 4)
  assert.equal(snapshot.visibleLines[0].text.trimEnd(), 'hello')
  assert.equal(
    snapshot.cells.find((cell) => cell.row === 3 && cell.col === 11).text,
    'Z',
  )
  assert.equal(snapshot.cursorRow, 3)
  assert.equal(snapshot.cursorCol, 11)
})

test('leaving the alternate screen restores the primary display', (t) => {
  const terminal = createTerminal({ cols: 20, rows: 4, scrollbackLimit: 0 })
  t.after(() => terminal.dispose())
  terminal.feed('primary')
  // Buffer switching does not imply cursor homing; address the first cell explicitly.
  terminal.feed('\x1b[?1049h\x1b[HALT')
  assert.equal(terminal.snapshot().isAltScreen, true)
  assert.equal(terminal.snapshot().visibleLines[0].text.trimEnd(), 'ALT')
  terminal.feed('\x1b[?1049l')
  assert.equal(terminal.snapshot().isAltScreen, false)
  assert.equal(terminal.snapshot().visibleLines[0].text.trimEnd(), 'primary')
})
