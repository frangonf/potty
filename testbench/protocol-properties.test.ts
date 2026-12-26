import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fc from 'fast-check'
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
  const chunks = fc.array(fc.integer({ min: 1, max: 64 }), {
    minLength: 1,
    maxLength: 16,
  })
  return fc.assert(
    fc.property(batches, chunks, (messages, sizes) => {
      const lines = messages.map((m) => JSON.stringify(m))
      const limit = Math.max(...lines.map((line) => Buffer.byteLength(line)))
      const data = Buffer.from(lines.join('\n') + '\n')
      const seen: unknown[] = []
      const reader = wire.lineReader(limit, (message) => {
        wire.validateRequest(message)
        seen.push(message)
      })
      let offset = 0
      while (offset < data.length) {
        for (const size of sizes) {
          reader.write(data.subarray(offset, offset + size))
          offset += size
          if (offset >= data.length) break
        }
      }
      reader.end()
      assert.deepEqual(seen, messages)
      const small = wire.lineReader(limit - 1, () => {})
      assert.throws(() => small.write(data), /Frame size limit/)
      const partial = wire.lineReader(limit, () => {})
      partial.write(data.subarray(0, -1))
      assert.throws(() => partial.end(), /Truncated frame/)
    }),
    { seed: 0x706f7474, numRuns: 100 },
  )
})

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
      seed: 0x67726964,
      numRuns: 100,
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
    { seed: 0x63656c6c, numRuns: 100 },
  )
})
