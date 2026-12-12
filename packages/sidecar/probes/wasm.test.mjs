import { test } from 'node:test'
import assert from 'node:assert/strict'
import { displayCases, inputCases } from './engine-contract.mjs'
import { loadWasm, verifyModule } from '../vt.mjs'

const { createTerminal, version } = await loadWasm(process.env.POTTY_VT_WASM)
displayCases('WASM ' + version, createTerminal)
inputCases('WASM input ' + version, createTerminal)

test('a different module cannot replace the pinned release', () => {
  assert.throws(
    () => verifyModule(Buffer.from('not wasm'), '1.1.0'),
    /checksum/,
  )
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
