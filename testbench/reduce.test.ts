import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as runtime from '../dist/runtime/packages/session/reduce.mjs'
import type { WorkFile } from '../packages/protocol/src/files.ts'

const { reduceFilter }: typeof import('../packages/session/src/reduce.ts') =
  runtime
const bytes = (s: string) => new TextEncoder().encode(s)
const result = (s: string, exitCode = 0) => ({ exitCode, stdout: bytes(s) })
const fixture = (input: string, expected: string) => [
  { path: 'filter.sh', bytes: bytes('cut -d " " -f2 "$1"\n') },
  { path: 'input.txt', bytes: bytes(input) },
  { path: 'expected.txt', bytes: bytes(expected) },
]
const baseline = () => fixture('1 a\n2  b\n3 c\n', 'a\nb\nc\n')
const failed = bytes('a\n\nc\n')

test('a singleton witness keeps paired rows, including a blank actual line, and confirms twice', async () => {
  const files = baseline()
  const minimal = fixture('2  b\n', 'b\n')
  let calls = 0
  const reduced = await reduceFilter(files, failed, async (selected) => {
    calls++
    assert.deepEqual(selected, minimal)
    return result('\n')
  })
  assert.equal(calls, 2)
  assert.deepEqual(reduced, { files: minimal, result: result('\n'), runs: 2 })
  assert.deepEqual(files, baseline())
})

test('retain context when necessary and reject a different first mismatch', async () => {
  const input = (files: WorkFile[]) => new TextDecoder().decode(files[1]!.bytes)
  for (const retain of ['1 a', '3 c']) {
    const reduced = await reduceFilter(baseline(), failed, async (selected) => {
      const text = input(selected)
      if (!text.includes(retain)) return result('other\n')
      return result(retain === '1 a' ? 'a\n\n' : '\nc\n')
    })
    assert.deepEqual(
      reduced?.files,
      retain === '1 a'
        ? fixture('1 a\n2  b\n', 'a\nb\n')
        : fixture('2  b\n3 c\n', 'b\nc\n'),
    )
  }
  assert.equal(
    await reduceFilter(baseline(), failed, async (selected) => {
      if (selected[1]!.bytes.length === 5) return result('b\n')
      return result(input(selected).startsWith('1') ? 'x\n\n' : 'b\n\n')
    }),
    undefined,
  )
})

test('skip unsupported baseline formats and passing checks without launching a guest', async () => {
  for (const [files, stdout] of [
    [fixture('one\n', 'a\n'), bytes('z\n')],
    [fixture('a\n'.repeat(257), 'b\n'.repeat(257)), bytes('c\n'.repeat(257))],
    [fixture('one\ntwo', 'a\nb\n'), bytes('x\ny\n')],
    [fixture('one\ntwo\n', 'a\nb'), bytes('x\ny\n')],
    [baseline(), bytes('a\nb\nc\n')],
    [baseline(), bytes('a\nb\n')],
    [baseline(), bytes('a\n\nc')],
    [baseline(), bytes('a\n\t\nc\n')],
    [baseline(), bytes('a\n\r\nc\n')],
    [baseline(), bytes('a\nΩ\nc\n')],
  ] as const) {
    assert.equal(
      await reduceFilter(files, stdout, async () =>
        assert.fail('unexpected launch'),
      ),
      undefined,
    )
  }
})

test('reject nonzero exits, inconsistent reruns and malformed outputs and propagate cancellation', async () => {
  for (const next of [
    result('\n', 1),
    result('changed\n'),
    result('\n\n'),
    result(''),
  ]) {
    let calls = 0
    assert.equal(
      await reduceFilter(baseline(), failed, async () =>
        ++calls === 1 ? result('\n') : next,
      ),
      undefined,
    )
    assert.equal(calls, 2)
  }
  await assert.rejects(
    reduceFilter(baseline(), failed, async () => {
      throw Error('cancelled')
    }),
    /cancelled/,
  )
})

test('invalid attempts never reach confirmation, even when the first row matches the failure', async () => {
  for (const output of [
    result('wrong\n', 1),
    result('wrong\nextra\n'),
    result('wrong'),
    result('\x7f\n'),
  ]) {
    let calls = 0
    const reduced = await reduceFilter(
      fixture('0\n1\n', 'a\nb\n'),
      bytes('wrong\nb\n'),
      async () => {
        calls++
        return output
      },
    )
    assert.equal(reduced, undefined)
    assert.equal(calls, 1)
  }
})

test('the stdout limit includes both line endings and accepts printable ASCII endpoints', async () => {
  const files = fixture('0\n1\n', 'a\nb\n')
  const long = ' ' + '~'.repeat(65532) + '\n'
  const reduced = await reduceFilter(files, bytes(long + 'b\n'), async () =>
    result(long),
  )
  assert.equal(reduced?.runs, 2)
  assert.equal(
    await reduceFilter(files, bytes(long + 'bb\n'), async () =>
      assert.fail('oversized baseline'),
    ),
    undefined,
  )
})

test('bound the full search including confirmation at ten runs', async () => {
  const inputs = 'x\n'.repeat(128) + 'y\n' + 'x\n'.repeat(127)
  let calls = 0
  const reduced = await reduceFilter(
    fixture(inputs, 'x\n'.repeat(256)),
    bytes(inputs),
    async (selected) => {
      calls++
      const n = selected[1]!.bytes.length / 2
      return n >= 128
        ? { exitCode: 0, stdout: selected[1]!.bytes }
        : result('x\n'.repeat(n))
    },
  )
  assert.equal(calls, 10)
  assert.equal(reduced?.runs, calls)
  assert.equal(reduced?.files[1]!.bytes.length, 256)
})
