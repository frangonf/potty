import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fc from 'fast-check'
import wire from '../dist/runtime/packages/protocol/wire.cjs'
import { loadWasm } from '../dist/runtime/packages/sidecar/vt.mjs'
import type { CreateTerminal } from '../packages/sidecar/src/types.ts'
import { generation } from './generation.ts'
import { chunks, sizes } from './stream-chunks.ts'

const createTerminal = (await loadWasm()).createTerminal as CreateTerminal

// The corpus also seeds the generator. Exercise split UTF-8 and sequences
// with side effects, including replies, command metadata and buffer changes.
const corpus = [
  'e\u0301界👋🏽\r\n',
  ' \t \b',
  '\x1b[31;1mAA\x1b[0m',
  '\x1b[2J\x1b[H',
  '\x1b[2;3H\x1b[6n',
  '\x1b[5n',
  '\x1b[?25l',
  '\x1b[?25h',
  '\x1b[?1049h',
  '\x1b[?1049l',
  '\x1b[?1000h',
  '\x1b[?1000l',
  '\x1b[?2004h',
  '\x1b[?2004l',
  '\x1b]133;C\x07',
  '\x1b]133;D;7\x1b\\',
]
const stream = fc.array(
  fc.oneof(
    { weight: 5, arbitrary: fc.constantFrom(...corpus) },
    { weight: 1, arbitrary: fc.uint8Array({ maxLength: 12 }) },
  ),
  { minLength: 1, maxLength: 30 },
)

function run(input: Iterable<Uint8Array>, cols: number, rows: number) {
  const term = createTerminal({ cols, rows, scrollbackLimit: 50 })
  try {
    const replies: Uint8Array[] = []
    for (const chunk of input) {
      term.feed(chunk)
      replies.push(term.readReplies())
    }
    const snapshot = term.snapshot()
    wire.validateSnapshot(snapshot)
    // Runs read the clock independently. Preserve ordinal, result and status.
    const commands = snapshot.commands?.map(
      ({ ordinal, exitCode, outcome }) => ({ ordinal, exitCode, outcome }),
    )
    assert.equal(term.readReplies().length, 0)
    return {
      snapshot: { ...snapshot, commands },
      replies: Buffer.concat(replies),
    }
  } finally {
    term.dispose()
  }
}

test('the headless engine preserves the screen and ordered replies across arbitrary byte splits', () =>
  fc.assert(
    fc.property(
      stream,
      sizes,
      fc.integer({ min: 4, max: 60 }),
      fc.integer({ min: 2, max: 12 }),
      (parts, widths, cols, rows) => {
        const bytes = Buffer.concat(
          parts.map((p) => (typeof p === 'string' ? Buffer.from(p) : p)),
        )
        const expected = run([bytes], cols, rows)
        assert.deepEqual(run(chunks(bytes, widths), cols, rows), expected)
      },
    ),
    { ...generation(0x76746279, 40), examples: [[corpus, [1], 12, 4]] },
  ))
