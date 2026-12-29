import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fc from 'fast-check'
import { TaskTranscript } from '../dist/runtime/packages/sidecar/transcript.mjs'
import wire from '../dist/runtime/packages/protocol/wire.cjs'
import { generation } from './generation.ts'
import { chunks, sizes } from './stream-chunks.ts'

// A single, strict decode followed by a cut on a code point boundary is
// independent of the worker's streaming decoder, CR state and rolling tail.
function reference(data: Uint8Array) {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      data,
    )
  } catch {
    return null
  }
  text = text.replaceAll('\r\n', '\n')
  for (const char of text) {
    const n = char.codePointAt(0)!
    if ((n < 32 && n !== 9 && n !== 10) || (n >= 127 && n < 160)) return null
  }
  const start = Math.max(0, text.length - 65536)
  const split =
    text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff
  return { text: text.slice(start + Number(split)), truncated: start > 0 }
}

const pieces = fc.array(
  fc.oneof(
    {
      weight: 6,
      arbitrary: fc.constantFrom(
        'a',
        '界',
        'e\u0301',
        '📟',
        '\r\n',
        '\t',
        '\n',
        '\ufeff',
      ),
    },
    {
      weight: 1,
      arbitrary: fc.constantFrom('\x1b[2J', '\r', '\x7f', '\u009b'),
    },
    { weight: 1, arbitrary: fc.uint8Array({ maxLength: 8 }) },
  ),
  { maxLength: 32 },
)

test('streamed capture agrees with strict decoding, including partial characters and invalid tails', () =>
  fc.assert(
    fc.property(pieces, sizes, (parts, widths) => {
      const data = Buffer.concat(
        parts.map((p) => (typeof p === 'string' ? Buffer.from(p) : p)),
      )
      const capture = new TaskTranscript()
      for (const chunk of chunks(data, widths)) {
        capture.push(chunk)
        capture.push(new Uint8Array())
      }
      const result = capture.finish()
      wire.validateTranscript(result)
      assert.deepEqual(result, reference(data))
    }),
    {
      ...generation(0x63726c66),
      examples: [
        [['\ufeff', '\r\n', '界'], [1]],
        [['a', '\r', Uint8Array.of(0xf0)], [1]],
        [['\x1b[2J', 'after'], [1]],
      ],
    },
  ))

test('the retained tail drops only a split surrogate and any later control invalidates the whole capture', () => {
  for (const n of [65533, 65534, 65535, 65536, 65537]) {
    const prefix = Buffer.from('💡' + 'a'.repeat(n))
    const capture = new TaskTranscript()
    capture.push(prefix)
    assert.deepEqual(capture.finish(), reference(prefix))
  }
  for (const end of [
    Buffer.from('b\r\n'),
    Buffer.from('\x1b'),
    Buffer.from([0xc3]),
  ]) {
    const prefix = Buffer.from('a'.repeat(65537) + '💡')
    const capture = new TaskTranscript()
    capture.push(prefix)
    capture.push(end)
    assert.deepEqual(capture.finish(), reference(Buffer.concat([prefix, end])))
  }
})
