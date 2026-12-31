import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prepareWithheld as prepare } from '../dist/runtime/packages/session/withheld.mjs'

const prepareWithheld =
  prepare as typeof import('../packages/session/src/withheld.ts').prepareWithheld

const base = '1'.repeat(64)
const script = 'cat "$1"\n'
const encode = (text: string) => new TextEncoder().encode(text)
const files = () => [
  { path: 'filter.sh', bytes: Buffer.from(script) },
  { path: 'input.txt', bytes: encode('public\n') },
  { path: 'expected.txt', bytes: encode('public\n') },
]
const cases = Array.from({ length: 4 }, (_, i) => ({
  input: 'input ' + i + '\n',
  expected: 'output ' + i + '\n',
}))

test('all 120 combinations of success, byte mismatch and failed exit check every selected input', async () => {
  for (let count = 1; count <= 4; count++) {
    const candidate = files()
    const suite = { base, cases: structuredClone(cases.slice(0, count)) }
    const check = prepareWithheld(base, candidate, suite)
    // Buffer.slice aliases the source. Editing any input after approval or
    // scribbling on the runner's view must not alter a subsequent check.
    candidate[0]!.bytes.fill(0)
    suite.cases[0]!.expected = 'changed'
    suite.cases.length = 0
    for (let variant = 0; variant < 3 ** count; variant++) {
      let i = 0
      const passed = await check(async (...args) => {
        assert.equal(args.length, 2)
        const [program, input] = args
        const fixture = cases[i]!
        assert.deepEqual(program, encode(script))
        assert.deepEqual(input, encode(fixture.input))
        program.fill(0)
        input.fill(0)
        const outcome = Math.floor(variant / 3 ** i) % 3
        i++
        const stdout = encode(fixture.expected)
        if (outcome === 1) stdout[0] = 0x4f
        return { exitCode: outcome === 2 ? 1 : 0, stdout }
      })
      assert.equal(i, count)
      assert.equal(passed, variant === 0)
    }
  }
})

test('the entire public and private input set is validated before a runner is available', () => {
  const valid = { base, cases }
  for (const invalid of [
    null,
    'invalid',
    'xx', // Two enumerable keys do not make a primitive a suite.
    {},
    { base },
    { cases },
    { ...valid, base: 'other' },
    { ...valid, extra: true },
    ...[null, {}, [], [...cases, { input: 'fifth', expected: '' }]].map(
      (entries) => ({ base, cases: entries }),
    ),
  ])
    assert.throws(() => prepareWithheld(base, files(), invalid), {
      message: 'Missing verification suite.',
    })
  // Private contents must stay out of any diagnostic.
  for (const entries of [
    [null],
    [{ input: 1, expected: '' }],
    [{ input: 'ok', expected: 0 }],
    [{ input: 'public\n', expected: 'changed' }],
    [{ ...cases[0]!, extra: true }],
    [cases[0], cases[1], cases[0]],
  ])
    assert.throws(
      () => prepareWithheld(base, files(), { base, cases: entries }),
      {
        message: 'Invalid verification case.',
      },
    )
  for (const last of [
    { input: 'bad\r', expected: '' },
    { input: 'ok', expected: 'bad\0' },
  ])
    assert.throws(
      () => prepareWithheld(base, files(), { base, cases: [cases[0], last] }),
      {
        message: 'Use printable ASCII text with LF line endings.',
      },
    )
  const candidate = files()
  candidate[2]!.path = 'other.txt'
  assert.throws(() => prepareWithheld(base, candidate, valid))
})
