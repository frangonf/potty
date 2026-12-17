import assert from 'node:assert/strict'
import { test } from 'node:test'
import runtime from '../dist/runtime/packages/protocol/wire.cjs'
import type { Request } from '../packages/protocol/src/index.ts'

const wire: typeof import('../packages/protocol/src/wire.ts').default = runtime
const spawn = { type: 'spawn', cols: 80, rows: 24 } as const

function upperBound(
  label: string,
  limit: number,
  request: (n: number) => Request,
  error: RegExp,
) {
  test(label, () => {
    for (const n of [limit - 1, limit])
      assert.doesNotThrow(() => wire.validateRequest(request(n)), String(n))
    assert.throws(() => wire.validateRequest(request(limit + 1)), error)
  })
}

for (const type of ['input', 'paste'] as const) {
  // Fill all but four bytes with multibyte characters.
  const prefix = '🌊'.repeat(4095)
  upperBound(
    `${type} accepts up to 16 KiB of UTF-8`,
    16384,
    (n) => ({
      type,
      text: prefix + 'x'.repeat(n - Buffer.byteLength(prefix)),
    }),
    /Input size/,
  )
}
upperBound(
  'rename accepts up to 64 characters',
  64,
  (n) => ({ type: 'rename', name: 'a'.repeat(n) }),
  /Invalid name/,
)
upperBound(
  'spawn accepts up to 20000 scrollback lines',
  20000,
  (scrollback) => ({ ...spawn, scrollback }),
  /Invalid scrollback/,
)
upperBound(
  'key accepts a three-bit modifier mask',
  7,
  (mods) => ({ type: 'key', action: 'press', code: 'KeyA', mods }),
  /Invalid modifiers/,
)
upperBound(
  'spawn accepts up to 128 arguments including the executable',
  128,
  (n) => ({ ...spawn, argv: ['/bin/true', ...Array<string>(n - 1).fill('a')] }),
  /argument|argv/i,
)

upperBound(
  'spawn counts JSON escaping and UTF-8 toward the 16 KiB argument limit',
  16384,
  (n) => {
    const prefix = '界"'.repeat(3000)
    const used = Buffer.byteLength(JSON.stringify(['/bin/true', prefix]))
    return { ...spawn, argv: ['/bin/true', prefix + 'a'.repeat(n - used)] }
  },
  /Invalid task arguments/,
)

test('session limits are integers from one through eight', () => {
  const request = (limit: unknown) =>
    wire.validateRequest({ type: 'setSessionLimit', limit })
  for (const n of [1, 4, 8]) assert.doesNotThrow(() => request(n))
  for (const n of [0, 1.5, 9, '4', null])
    assert.throws(() => request(n), /session limit/)
})

test('a receiver can stop before the next frame in the same chunk', () => {
  const seen: unknown[] = []
  const reader = wire.lineReader(64, (message) => {
    seen.push(message)
    return seen.length < 2
  })
  reader.write(Buffer.from('1\n2\n3\n'))
  reader.end()
  assert.deepEqual(seen, [1, 2])
})

test('transcripts allow plain text up to 65536 characters and reject control sequences', () => {
  const valid = { text: 'a'.repeat(65534) + '\t\n', truncated: false }
  wire.validateTranscript(valid)
  wire.validateTranscript(null)
  for (const invalid of [
    { ...valid, text: valid.text + 'a' },
    { ...valid, text: '\x1b[2J' },
    { ...valid, text: '\u009b2J' },
    { ...valid, text: 1 },
    { ...valid, truncated: 0 },
    { ...valid, extra: true },
  ])
    assert.throws(
      () => wire.validateTranscript(invalid),
      /Invalid task transcript/,
    )
})

test('frame budgets reserve room for startup and the manager envelope', () => {
  assert.equal(wire.MAX_STARTUP_BYTES, 256 * 1024)
  assert.equal(wire.MAX_REQUEST_BYTES, 64 * 1024)
  assert.equal(wire.MAX_WORKER_FRAME_BYTES, 8 * 1024 * 1024)
  assert.equal(wire.MAX_FRAME_BYTES, wire.MAX_WORKER_FRAME_BYTES + 256)
})
