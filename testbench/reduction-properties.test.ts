import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import * as fc from 'fast-check'
import {
  createBundle,
  parseBundle,
} from '../dist/runtime/packages/protocol/bundle.mjs'
import { createPatch } from '../dist/runtime/packages/protocol/patch.mjs'
import * as reduce from '../dist/runtime/packages/session/reduce.mjs'
import * as verify from '../dist/runtime/packages/session/verify.mjs'
import { generation } from './generation.ts'

const { reduceFilter }: typeof import('../packages/session/src/reduce.ts') =
  reduce
const { verifyPatch }: typeof import('../packages/session/src/verify.ts') =
  verify
const bytes = (s: string) => new TextEncoder().encode(s)
const hash = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const files = (input: string, expected: string) => [
  { path: 'filter.sh', bytes: bytes('original') },
  { path: 'input.txt', bytes: bytes(input) },
  { path: 'expected.txt', bytes: bytes(expected) },
]

// The runner is a deterministic row transformation. Generated files are data.
test('reduction preserves the failing pair and original script even when runners reuse their buffers', () =>
  fc.assert(
    fc.property(
      fc.integer({ min: 2, max: 256 }),
      fc.nat(255),
      fc.boolean(),
      async (length, index, flaky) => {
        const bad = index % length
        const rows = Array.from({ length }, (_, i) => String(i) + '\n')
        const expected = rows.map((r) => 'ok ' + r)
        const actual = expected.with(bad, 'wrong\n')
        const baseline = files(rows.join(''), expected.join(''))
        const original = structuredClone(baseline)
        const minimal = files(rows[bad]!, expected[bad]!)
        let runs = 0
        const result = await reduceFilter(
          baseline,
          bytes(actual.join('')),
          async (selection) => {
            runs++
            assert.deepEqual(selection, minimal)
            // The guest may take ownership of all its input buffers.
            for (const file of selection) file.bytes.fill(0)
            return {
              exitCode: 0,
              stdout: bytes(flaky && runs === 2 ? 'other\n' : 'wrong\n'),
            }
          },
        )
        assert.equal(runs, 2)
        assert.deepEqual(baseline, original)
        assert.deepEqual(
          result,
          flaky
            ? undefined
            : {
                files: minimal,
                result: { exitCode: 0, stdout: bytes('wrong\n') },
                runs: 2,
              },
        )
        result?.files[0]!.bytes.fill(0)
        assert.deepEqual(baseline, original)
      },
    ),
    {
      ...generation(0x70616972, 50),
      examples: [
        [2, 0, false],
        [256, 255, true],
      ],
    },
  ))

test('a context-dependent failure is searched only in smaller paired ranges containing its first mismatch', () =>
  fc.assert(
    fc.property(
      fc.integer({ min: 2, max: 256 }),
      fc.nat(255),
      fc.nat(255),
      async (length, index, keep) => {
        const bad = index % length
        const required = 2 + (keep % (length - 1))
        const rows = Array.from({ length }, (_, i) => i + '\n')
        const expected = rows.map((r) => 'ok ' + r)
        const actual = expected.with(bad, 'wrong\n')
        const input = files(rows.join(''), expected.join(''))
        const attempts = new Set<string>()
        let best: string | undefined,
          confirmed = false,
          calls = 0
        const reduced = await reduceFilter(
          input,
          bytes(actual.join('')),
          async (selection) => {
            assert.ok(++calls <= 10)
            assert.equal(confirmed, false)
            const text = new TextDecoder().decode(selection[1]!.bytes)
            const indices = text.trimEnd().split('\n').map(Number)
            assert.ok(indices.length < length && indices.includes(bad))
            const range = (lines: string[]) =>
              lines.slice(indices[0]!, indices[0]! + indices.length).join('')
            assert.deepEqual(selection, files(range(rows), range(expected)))
            if (attempts.has(text)) {
              assert.equal(text, best)
              confirmed = true
            } else {
              attempts.add(text)
              if (indices.length >= required) best = text
            }
            return {
              exitCode: 0,
              stdout: bytes(
                range(indices.length >= required ? actual : expected),
              ),
            }
          },
        )
        if (best === undefined) assert.equal(reduced, undefined)
        else {
          assert.ok(confirmed && reduced)
          assert.deepEqual(reduced.files[1]!.bytes, bytes(best))
          assert.equal(reduced.runs, calls)
        }
      },
    ),
    {
      ...generation(0x726f7773, 40),
      examples: [
        [2, 0, 0],
        [2, 1, 0],
        [256, 128, 255],
        [256, 127, 254],
        [16, 8, 2],
        [9, 8, 1],
      ],
    },
  ))

test('patch evidence depends on the exact rerun, independent expected bytes and exit status', () =>
  fc.assert(
    fc.property(
      fc.string({ unit: fc.constantFrom('a', ' ', 'b', '\n'), maxLength: 80 }),
      fc.boolean(),
      fc.boolean(),
      fc.nat(255),
      async (text, drift, matches, code) => {
        const input = files('example\n', text)
        const failure = { exitCode: 1, stdout: bytes('failed') }
        const baseline = await parseBundle(
          await createBundle('filter', input, failure),
        )
        const patch = createPatch(baseline, 'changed')
        const output = bytes(matches ? text : text + '!')
        const scripts: string[] = []
        const pending = verifyPatch(baseline, patch, async (selection) => {
          scripts.push(new TextDecoder().decode(selection[0]!.bytes))
          assert.deepEqual(selection.slice(1), input.slice(1))
          selection[2]!.bytes = output
          if (scripts.length === 1)
            return drift ? { ...failure, stdout: bytes('different') } : failure
          return { exitCode: code, stdout: output }
        })
        if (drift) {
          await assert.rejects(pending, /reproduce/)
          assert.deepEqual(scripts, ['original'])
        } else {
          const proof = await pending
          assert.deepEqual(scripts, ['original', 'changed'])
          assert.equal(proof.base, baseline.id)
          assert.notEqual(proof.candidate, baseline.id)
          assert.equal(proof.outputSha256, hash(output))
          assert.equal(proof.patchSha256, hash(bytes(patch)))
          assert.equal(proof.exitCode, code)
          assert.equal(proof.passed, code === 0 && matches)
        }
        assert.deepEqual(baseline.files, input)
      },
    ),
    {
      ...generation(0x72756e73, 50),
      examples: [
        ['', false, true, 0],
        ['a\n', false, false, 0],
        ['b', false, true, 255],
        ['a', true, true, 0],
      ],
    },
  ))
