import assert from 'node:assert/strict'
import { test } from 'node:test'
import runtime from '../dist/runtime/packages/protocol/wire.cjs'

const wire: typeof import('../packages/protocol/src/wire.ts').default = runtime

// Each case has an independent seed so failures can be replayed in isolation.
function random(seed: number) {
  return (limit: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 2 ** 32) * limit)
  }
}

test('chunking preserves complete UTF-8 requests and enforces per-frame byte limits', () => {
  const chars = Array.from('a界🌊e\u0301\n"\\\0')
  for (let seed = 1; seed <= 100; seed++) {
    const next = random(Math.imul(seed, 0x9e3779b1))
    const messages = Array.from({ length: 2 + next(8) }, () => ({
      type: next(2) ? 'input' : 'paste',
      text:
        '界' +
        Array.from({ length: next(64) }, () => chars[next(chars.length)]).join(
          '',
        ),
    }))
    const lines = messages.map((m) => JSON.stringify(m))
    const limit = Math.max(...lines.map((line) => Buffer.byteLength(line)))
    const data = Buffer.from(lines.join('\n') + '\n')
    const seen: unknown[] = []
    const reader = wire.lineReader(limit, (message) => {
      wire.validateRequest(message)
      seen.push(message)
    })
    for (let i = 0; i < data.length;) {
      const end = i + 1 + next(64)
      reader.write(data.subarray(i, end))
      i = end
    }
    reader.end()
    assert.deepEqual(seen, messages, `seed ${seed}`)

    const small = wire.lineReader(limit - 1, () => {})
    assert.throws(() => small.write(data), /Frame size limit/, `seed ${seed}`)
    const partial = wire.lineReader(limit, () => {})
    partial.write(data.subarray(0, -1))
    assert.throws(() => partial.end(), /Truncated frame/, `seed ${seed}`)
  }
})

test('valid grid requests reject out-of-range dimensions and unrelated fields', () => {
  const next = random(0x706f7474)
  for (const type of ['spawn', 'resize']) {
    for (let i = 0; i < 100; i++) {
      const request = { type, cols: 2 + next(239), rows: 2 + next(99) }
      const label = JSON.stringify(request)
      assert.doesNotThrow(() => wire.validateRequest(request), label)
      for (const change of [
        { cols: 241 + next(100) },
        { rows: 1 - next(100) },
        { cols: request.cols + 0.5 },
        { rows: 101 + next(100) },
        { cols: 1 - next(100) },
      ])
        assert.throws(
          () => wire.validateRequest({ ...request, ...change }),
          /Invalid dimensions/,
          JSON.stringify({ ...request, ...change }),
        )
      assert.throws(
        () => wire.validateRequest({ ...request, text: 'unexpected' }),
        /Invalid request/,
        label,
      )
    }
  }
})
