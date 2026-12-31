import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import * as fc from 'fast-check'
import { readRecording, record } from '../dist/runtime/apps/cli/replay.mjs'
import type { Snapshot } from '../packages/protocol/src/index.ts'
import type { Listener } from '../packages/sidecar/src/types.ts'
import { generation } from './generation.ts'

const secret = 'concealed'
function screen(glyphs: string[]): Snapshot {
  let col = 0
  const cells: Snapshot['cells'] = glyphs.map((text) => {
    const width = text === '界' ? 2 : 1
    const cell = {
      row: 0,
      col,
      text,
      width,
      invisible: text === secret,
    } as const
    col += width
    return cell
  })
  return {
    cols: Math.max(col, 2),
    rows: 2,
    cursorRow: 0,
    cursorCol: 0,
    cursorVisible: true,
    isAltScreen: false,
    cells,
    visibleLines: [{ row: 0, text: glyphs.join('') }],
  }
}

test('recording and replay preserve visible glyphs across resizes and omit concealed text on disk', async (t) => {
  const dir = mkdtempSync('/tmp/pt-record-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const line = fc.array(fc.constantFrom('a', '界', 'e\u0301', ' ', secret), {
    maxLength: 16,
  })
  let id = 0
  await fc.assert(
    fc.property(
      fc.array(line, { minLength: 1, maxLength: 6 }),
      async (lines) => {
        const file = join(dir, String(++id))
        const manager = {
          async open(
            receive: Listener,
            sessionId: string,
            _profile: unknown,
            options: { observe: boolean },
          ) {
            assert.equal(options.observe, true)
            for (const [i, glyphs] of lines.entries())
              receive({
                type: 'snapshot',
                sessionId,
                sequence: i + 1,
                snapshot: screen(glyphs),
              })
            receive({ type: 'exit', sessionId, exitCode: 0 })
            return { closed: Promise.resolve() }
          },
        }
        await record(manager, 'one', file)
        assert.equal(readFileSync(file, 'utf8').includes(secret), false)
        const frames = readRecording(file)
        assert.equal(frames.length, lines.length)
        for (const [i, glyphs] of lines.entries()) {
          const snapshot: Snapshot = frames[i]!.snapshot
          const input = screen(glyphs)
          assert.equal(snapshot.cols, input.cols)
          assert.deepEqual(
            snapshot.cells,
            input.cells.filter((c) => !c.invisible),
          )
          const text = glyphs
            .map((g) => (g === secret ? ' ' : g))
            .join('')
            .trimEnd()
          assert.deepEqual(snapshot.visibleLines, [
            { row: 0, text },
            { row: 1, text: '' },
          ])
        }
      },
    ),
    {
      ...generation(0x72656364, 40),
      examples: [[[[secret, '界', secret, 'a'], []]]],
    },
  )
})

test('incomplete recordings, invalid timestamps and malformed UTF-8 fail before playback', (t) => {
  const dir = mkdtempSync('/tmp/pt-replay-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'recording')
  const header = { format: 'potty-visible', version: 1 }
  const frame = { ms: 5, snapshot: screen(['a']) }
  const end = { end: 'stopped' }
  function encode(...values: unknown[]) {
    return Buffer.from(
      values.map((value) => JSON.stringify(value) + '\n').join(''),
    )
  }
  for (const body of [
    encode(header, frame),
    encode(header, frame, { ...frame, ms: 4 }, end),
    encode(header, { ...frame, ms: 1.5 }, end),
    encode(header, { ...frame, snapshot: null }, end),
    encode(header, null, end),
  ]) {
    writeFileSync(file, body)
    assert.throws(() => readRecording(file), { name: 'Error' })
  }
  const bytes = encode(header, frame, end)
  const offset = bytes.indexOf('"text":"a"') + 8
  assert.equal(bytes[offset], 97)
  bytes[offset] = 255
  writeFileSync(file, bytes)
  assert.throws(() => readRecording(file), /recording/i)
})

test('a failed or lost observer cannot publish a successful recording', async (t) => {
  const dir = mkdtempSync('/tmp/pt-loss-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const failure of ['error', 'closed']) {
    let released = 0
    const manager = {
      async open(receive: Listener) {
        receive({
          type: 'snapshot',
          sessionId: 'one',
          sequence: 1,
          snapshot: screen(['a']),
        })
        if (failure === 'error')
          receive({ type: 'error', message: 'synthetic failure' })
        return {
          closed: Promise.resolve(),
          async detach() {
            released++
          },
        }
      },
    }
    const file = join(dir, failure)
    await assert.rejects(
      record(manager, 'one', file),
      failure === 'error' ? /synthetic failure/ : /interrupted/,
    )
    assert.equal(released, failure === 'error' ? 1 : 0)
    assert.throws(() => readRecording(file), /recording/i)
  }
})
