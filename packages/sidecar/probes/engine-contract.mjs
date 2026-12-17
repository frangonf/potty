import assert from 'node:assert/strict'
import { test, describe } from 'node:test'
import wire from '../../../dist/runtime/packages/protocol/wire.cjs'

// Test adapters accept bytes and produce the same browser-facing snapshots.
// The input cases require a real encoder and PTY reply channel.
export function displayCases(name, createTerminal) {
  describe(name, () => {
    test('Ghostty preserves UTF-8 and styled cells across one-byte output chunks', (t) => {
      const terminal = createTerminal({ cols: 16, rows: 3, scrollbackLimit: 0 })
      t.after(() => terminal.dispose())
      for (const byte of Buffer.from('\x1b[1mAé界\x1b[0m'))
        terminal.feed(Buffer.from([byte]))
      const snapshot = terminal.snapshot({ includeCells: true })
      assert.equal(snapshot.visibleLines[0].text.trimEnd(), 'Aé界')
      assert.equal(snapshot.cursorRow, 0)
      assert.equal(snapshot.cursorCol, 4)
      const wide = snapshot.cells.find(
        (cell) => cell.row === 0 && cell.col === 2,
      )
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
      assert.equal(
        terminal.snapshot().visibleLines[0].text.trimEnd(),
        'primary',
      )
    })

    test('SGR mouse follows tracking mode, geometry and button state', (t) => {
      const term = createTerminal({ cols: 16, rows: 4, scrollbackLimit: 0 })
      t.after(() => term.dispose())
      const geometry = {
        screenWidth: 160,
        screenHeight: 80,
        cellWidth: 10,
        cellHeight: 20,
      }
      const click = (action) =>
        term.encodeMouse({ action, button: 'left', x: 10, y: 15 }, { geometry })
      assert.deepEqual(click('press'), Buffer.alloc(0))
      term.feed(Buffer.from('\x1b[?1000h\x1b[?1006h'))
      assert.deepEqual(click('press'), Buffer.from('\x1b[<0;2;1M'))
      assert.deepEqual(click('release'), Buffer.from('\x1b[<0;2;1m'))
      term.feed(Buffer.from('\x1b[?1000l'))
      assert.deepEqual(click('press'), Buffer.alloc(0))
    })

    test('link text, color and cursor visibility survive a resize round trip', (t) => {
      const term = createTerminal({ cols: 30, rows: 6, scrollbackLimit: 0 })
      t.after(() => term.dispose())
      term.feed(
        Buffer.from(
          '\x1b[?25l\x1b[38;2;11;22;33m\x1b]8;;https://example.org\x07Aé界\x1b]8;;\x07',
        ),
      )
      for (const cols of [16, 30]) {
        term.resize(cols, 6)
        const frame = term.snapshot({ includeCells: true })
        wire.validateSnapshot(frame)
        assert.equal(frame.cursorVisible, false)
        assert.equal(frame.visibleLines[0].text.trimEnd(), 'Aé界')
        assert.equal(
          frame.cells.find((c) => c.row === 0 && c.col === 2).foreground,
          '#0b1621',
        )
      }
    })
  })
}

export function inputCases(name, createTerminal) {
  describe(name, () => {
    function open(t) {
      const term = createTerminal({ cols: 40, rows: 6, scrollbackLimit: 0 })
      t.after(() => term.dispose())
      return term
    }
    test('cursor keys change with application mode and return to normal', (t) => {
      const term = open(t)
      for (const [mode, expected] of [
        ['', '\x1b[A'],
        ['\x1b[?1h', '\x1bOA'],
        ['\x1b[?1l', '\x1b[A'],
      ]) {
        if (mode) term.feed(Buffer.from(mode))
        assert.deepEqual(term.encodeKey('ArrowUp'), Buffer.from(expected))
      }
    })
    test('multiline paste requires brackets and never leaks refused text', (t) => {
      const term = open(t)
      const text = 'café\n界'
      assert.equal(term.paste(text), 'refused')
      assert.deepEqual(term.readReplies(), Buffer.alloc(0))
      term.feed(Buffer.from('\x1b[?2004h'))
      assert.equal(term.paste(text), 'pasted')
      assert.deepEqual(
        term.readReplies(),
        Buffer.from('\x1b[200~' + text + '\x1b[201~'),
      )
      assert.equal(term.paste('a\x1b[201~b'), 'refused')
      assert.deepEqual(term.readReplies(), Buffer.alloc(0))
    })
    test('split cursor queries produce exactly one ordered response each without drawing', (t) => {
      const term = open(t)
      term.feed(Buffer.from('\x1b[2;5H\x1b[6'))
      assert.deepEqual(term.readReplies(), Buffer.alloc(0))
      term.feed(Buffer.from('n\x1b[3;9H\x1b[6n'))
      assert.deepEqual(term.readReplies(), Buffer.from('\x1b[2;5R\x1b[3;9R'))
      term.snapshot({ includeCells: true })
      assert.deepEqual(term.readReplies(), Buffer.alloc(0))
    })
  })
}
