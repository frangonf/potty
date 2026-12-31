import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fc from 'fast-check'
import { generation } from './generation.ts'
import { chunks, sizes } from './stream-chunks.ts'
import runtime from '../dist/runtime/packages/protocol/wire.cjs'

const wire: typeof import('../packages/protocol/src/wire.ts').default = runtime

const grid = fc.record({
  cols: fc.integer({ min: 2, max: 240 }),
  rows: fc.integer({ min: 2, max: 100 }),
})

test('chunking preserves complete UTF-8 requests and enforces per-frame byte limits', () => {
  const request = fc.record(
    {
      type: fc.constantFrom('input', 'paste'),
      text: fc
        .string({
          unit: fc.constantFrom(...Array.from('a界🌊e\u0301\n"\\\0')),
          maxLength: 64,
        })
        .map((text) => '界' + text),
    },
    { noNullPrototype: true },
  )
  const batches = fc.array(request, { minLength: 2, maxLength: 9 })
  const splitSizes = fc.array(fc.integer({ min: 1, max: 64 }), {
    minLength: 1,
    maxLength: 16,
  })
  return fc.assert(
    fc.property(batches, splitSizes, (messages, widths) => {
      const lines = messages.map((m) => JSON.stringify(m))
      const limit = Math.max(...lines.map((line) => Buffer.byteLength(line)))
      const data = Buffer.from(lines.join('\n') + '\n')
      const seen: unknown[] = []
      const reader = wire.lineReader(limit, (message) => {
        wire.validateRequest(message)
        seen.push(message)
      })
      for (const chunk of chunks(data, widths)) reader.write(chunk)
      reader.end()
      assert.deepEqual(seen, messages)
      const small = wire.lineReader(limit - 1, () => {})
      assert.throws(() => small.write(data), /Frame size limit/)
      const partial = wire.lineReader(limit, () => {})
      partial.write(data.subarray(0, -1))
      assert.throws(() => partial.end(), /Truncated frame/)
    }),
    generation(0x706f7474),
  )
})

test('invalid UTF-8, broken JSON and partial final records never deliver a request', () =>
  fc.assert(
    fc.property(
      fc.string({ maxLength: 32 }),
      sizes,
      fc.constantFrom(
        [0x80],
        [0xc0, 0x80],
        [0xed, 0xa0, 0x80],
        [0xf4, 0x90, 0x80, 0x80],
        [0xf0, 0x9f],
      ),
      (text, widths, invalid) => {
        const line = JSON.stringify({ type: 'input', text })
        const prefix = Buffer.from(line.slice(0, -2))
        const malformed = Buffer.concat([prefix, Buffer.from(invalid)])
        for (const data of [
          malformed,
          Buffer.concat([malformed, Buffer.from('"}\n' + line + '\n')]),
          Buffer.from(line + '!\n' + line + '\n'),
          Buffer.from(line),
        ]) {
          const seen: unknown[] = []
          const reader = wire.lineReader(65536, (message) => seen.push(message))
          assert.throws(() => {
            for (const chunk of chunks(data, widths)) reader.write(chunk)
            reader.end()
          }, /encoded data|JSON|Truncated frame/)
          assert.deepEqual(seen, [])
        }
      },
    ),
    generation(0x75746638),
  ))

test('valid grid requests reject out-of-range dimensions and unrelated fields', () => {
  return fc.assert(
    fc.property(grid, fc.integer({ min: 0, max: 99 }), (size, extra) => {
      for (const type of ['spawn', 'resize']) {
        const request = { type, ...size }
        assert.doesNotThrow(() => wire.validateRequest(request))
        for (const change of [
          { cols: 241 + extra },
          { rows: 1 - extra },
          { cols: size.cols + 0.5 },
          { rows: 101 + extra },
          { cols: 1 - extra },
        ])
          assert.throws(
            () => wire.validateRequest({ ...request, ...change }),
            /Invalid dimensions/,
          )
        assert.throws(
          () => wire.validateRequest({ ...request, text: 'unexpected' }),
          /Invalid request/,
        )
      }
    }),
    {
      ...generation(0x67726964),
      examples: [
        [{ cols: 240, rows: 100 }, 0],
        [{ cols: 2, rows: 2 }, 0],
      ],
    },
  )
})

test('snapshot coordinates use zero-based bounds on both axes', () => {
  return fc.assert(
    fc.property(grid, ({ cols, rows }) => {
      const row = rows - 1
      const col = cols - 1
      const cell = { row, col, text: 'a', width: 1 }
      const snapshot = {
        cols,
        rows,
        cursorVisible: true,
        isAltScreen: false,
        cursorRow: row,
        cursorCol: col,
        visibleLines: [{ row, text: 'a' }],
        cells: [cell],
      }
      wire.validateSnapshot(snapshot)
      for (const change of [
        { cursorCol: cols },
        { cursorRow: rows },
        { cursorRow: -1 },
        { cursorCol: -1 },
        { visibleLines: [{ row: rows, text: 'a' }] },
        { cells: [{ ...cell, col: cols }] },
        { cells: [{ ...cell, row: rows }] },
        { cells: [{ ...cell, col: -1 }] },
        { cells: [{ ...cell, row: -1 }] },
      ])
        assert.throws(
          () => wire.validateSnapshot({ ...snapshot, ...change }),
          /Invalid snapshot/,
        )
    }),
    generation(0x63656c6c),
  )
})
