import { test } from 'node:test'
import assert from 'node:assert/strict'
import { displayCases, inputCases } from './engine-contract.mjs'
import {
  loadWasm,
  verifyModule,
} from '../../../dist/runtime/packages/sidecar/vt.mjs'

const { createTerminal, version } = await loadWasm(process.env.POTTY_VT_WASM)
displayCases('WASM ' + version, createTerminal)
inputCases('WASM input ' + version, createTerminal)

test('a different module cannot replace the pinned release', () => {
  assert.throws(() => verifyModule(Buffer.from('not wasm')), /checksum/)
})

test('combined graphemes keep their codepoints and style across frames', (t) => {
  const term = createTerminal({ cols: 20, rows: 4, scrollbackLimit: 0 })
  t.after(() => term.dispose())
  term.feed(Buffer.from('\x1b[3;4;48;2;1;2;3me\u0301'))
  for (let n = 0; n < 2; n++) {
    const first = term.snapshot({ includeCells: true }).cells[0]
    assert.equal(first.text.normalize('NFC'), 'é')
    assert.equal(first.italic, true)
    assert.equal(first.underline, true)
    assert.equal(first.background, '#010203')
  }
})

test('reply bursts fail explicitly at the byte cap outside the WASM callback', (t) => {
  const term = createTerminal({ cols: 20, rows: 4, scrollbackLimit: 0 })
  t.after(() => term.dispose())
  assert.throws(
    () => term.feed(Buffer.from('\x1b[6n'.repeat(12000))),
    /reply limit/,
  )
})

test('semantic keys, focus and scroll use the live terminal modes', (t) => {
  const term = createTerminal({ cols: 30, rows: 4, scrollbackLimit: 100 })
  t.after(() => term.dispose())
  assert.equal(term.encodeKey('KeyC', 2).toString(), '\x03')
  assert.equal(term.encodeKey('Enter').toString(), '\r')
  assert.equal(term.encodeKey('F5').toString(), '\x1b[15~')
  assert.equal(term.encodeKey('Tab', 1).toString(), '\x1b[Z')
  assert.equal(term.focus(true), '')
  term.feed(Buffer.from('\x1b[?1004h\x1b[?1000hfirst\r\n2\r\n3\r\n4\r\nlast'))
  assert.equal(term.focus(true), '\x1b[I')
  assert.equal(term.focus(false), '\x1b[O')
  assert.equal(term.snapshot().mouseTracking, true)
  term.scroll(-2)
  assert.equal(term.snapshot().visibleLines[0].text, 'first')
  term.bottom()
  assert.equal(term.snapshot().visibleLines[3].text, 'last')
})

test('scrolling off the cursor hides it and returning restores it', (t) => {
  const term = createTerminal({ cols: 40, rows: 4, scrollbackLimit: 100 })
  t.after(() => term.dispose())
  term.feed('line\r\n'.repeat(20) + 'ready')
  term.scroll(-12)
  assert.equal(term.snapshot().cursorVisible, false)
  term.bottom()
  assert.equal(term.snapshot().cursorVisible, true)
})

test('full-screen redraw, synchronized progress and mouse drag preserve the prompt', (t) => {
  const term = createTerminal({ cols: 80, rows: 24, scrollbackLimit: 100 })
  t.after(() => term.dispose())
  term.feed('prompt> \x1b[?1049h\x1b[?1002h\x1b[?1006h\x1b[?2026h\x1b[2J\x1b[H')
  for (let n = 0; n < 100; n++)
    term.feed(Buffer.from('\r\x1b[Ktask ' + n + ' · 界'))
  term.feed('\x1b[?2026l')
  assert.equal(term.snapshot().visibleLines[0].text, 'task 99 · 界')
  const geometry = {
    screenWidth: 80,
    screenHeight: 24,
    cellWidth: 1,
    cellHeight: 1,
  }
  const move = (button) =>
    term
      .encodeMouse({ x: 4, y: 2, action: 'motion', button }, { geometry })
      .toString()
  assert.equal(move('none'), '')
  assert.equal(move('left'), '\x1b[<32;5;3M')
  term.feed('\x1b[?1002l\x1b[?1006l\x1b[?1049l')
  assert.equal(term.snapshot().visibleLines[0].text, 'prompt>')
})

test('string and byte feeds share the same ordered VT and image observer', (t) => {
  const term = createTerminal({ cols: 40, rows: 4, scrollbackLimit: 100 })
  t.after(() => term.dispose())
  term.feed('界\x1b_Ga=T,i=12,s=1,v=1,m=1,C=1;/wAA\x1b\\')
  term.feed(Buffer.from('\x1b_Gm=0;/w==\x1b\\'))
  term.feed('x\x1b[c')
  const screen = term.snapshot()
  assert.equal(screen.visibleLines[0].text, '界x')
  assert.equal(screen.graphics.placements[0].x, 2)
  assert.equal(term.readReplies().toString(), '\x1b_Gi=12;OK\x1b\\\x1b[?62;22c')
})
