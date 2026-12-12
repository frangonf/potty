import { test } from 'node:test'
import assert from 'node:assert/strict'
import { displayCases, inputCases } from './engine-contract.mjs'
import { loadWasm, verifyModule } from './wasm.mjs'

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
