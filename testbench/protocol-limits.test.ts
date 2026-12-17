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
