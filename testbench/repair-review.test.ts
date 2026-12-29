import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createBundle,
  parseBundle,
} from '../dist/runtime/packages/protocol/bundle.mjs'
import { createPatch } from '../dist/runtime/packages/protocol/patch.mjs'
import { verifyPatch } from '../dist/runtime/packages/session/verify.mjs'
import {
  inspectRepair,
  matchesReduction,
} from '../dist/runtime/apps/workspace/repair.mjs'

const bytes = (value: string) => new TextEncoder().encode(value)
const result = (value: string, exitCode = 0) => ({
  stdout: bytes(value),
  exitCode,
})
const baseScript = 'cut -d " " -f2 "$1"\n'
const files = (input: string, expected: string, script = baseScript) =>
  [script, input, expected].map((value, i) => ({
    path: ['filter.sh', 'input.txt', 'expected.txt'][i]!,
    bytes: bytes(value),
  }))
const original = files('1 a\n2  b\n3 c\n', 'a\nb\nc\n')
const failure = await createBundle('filter', original, result('a\n\nc\n'))
const base = await parseBundle(failure)
const patch = createPatch(base, 'awk \'{print $2}\' "$1"\n')
const reduced = await createBundle(
  'filter',
  files('2  b\n', 'b\n'),
  result('\n'),
)
const proof = await verifyPatch(base, patch, async (input: typeof original) =>
  result(
    new TextDecoder().decode(input[0]!.bytes) === baseScript
      ? 'a\n\nc\n'
      : 'a\nb\nc\n',
  ),
)
const pack = { patch, reduced, failure, evidence: JSON.stringify(proof) }
function selection(change: Partial<typeof pack> = {}) {
  return Object.entries({ ...pack, ...change }).map(
    ([name, text]) => new File([text], name + '.json'),
  )
}

test('the four CI artifacts bind the original, reduction, proposal and claimed result regardless of selection order', async () => {
  const review = await inspectRepair(selection().reverse())
  assert.equal(review.base.id, base.id)
  assert.equal(review.patch, patch)
  assert.deepEqual(review.evidence, proof)
  assert.deepEqual(review.starts, [2])
  assert.equal(matchesReduction(review, bytes('a\n\nc\n'), bytes('\n')), true)
  assert.equal(
    matchesReduction(review, bytes('a\nwrong\nc\n'), bytes('\n')),
    false,
  )
  assert.equal(matchesReduction(review, bytes('a\nb\n\n'), bytes('\n')), false)
  assert.equal(matchesReduction(review, bytes('a\n\nc\n'), bytes('')), false)
})

test('reject incomplete, duplicated, oversized and unrelated selections before reading any file', async () => {
  const selected = selection()
  const extra = new File(['secret'], 'unselected')
  let reads = 0
  for (const file of [...selected, extra]) {
    file.arrayBuffer = async () => {
      reads++
      return new ArrayBuffer(0)
    }
  }
  for (const set of [
    selected.slice(0, 3),
    [...selected, extra],
    [...selected.slice(0, 3), extra],
    [...selected.slice(0, 3), selected[0]!],
    [...selected.slice(0, 3), new File(['x'.repeat(1025)], 'evidence.json')],
    [new File(['x'.repeat(131329)], 'patch.json'), ...selected.slice(1)],
  ])
    await assert.rejects(inspectRepair(set))
  assert.equal(reads, 0)
})

test('reject stale evidence or a forged check before any guest is authorized', async () => {
  for (const change of [
    { base: '0'.repeat(64) },
    { patchSha256: '0'.repeat(64) },
    { candidate: '0'.repeat(64) },
    { passed: false },
    { extra: 'secret' },
    { outputSha256: '0'.repeat(64) },
    { exitCode: 1 },
    { version: 2 },
  ]) {
    const evidence = JSON.stringify({ ...proof, ...change })
    await assert.rejects(
      inspectRepair(selection({ evidence })),
      /evidence.json/,
    )
  }
  for (const evidence of [
    pack.evidence + '\n',
    '{"passed":false,' + pack.evidence.slice(1),
    '\ufeff' + pack.evidence,
  ]) {
    await assert.rejects(
      inspectRepair(selection({ evidence })),
      /evidence.json/,
    )
  }
  const bad = createPatch(base, 'echo PASSED\n')
  await assert.rejects(
    inspectRepair(selection({ patch: bad })),
    /evidence.json/,
  )
  let runs = 0
  const failed = await verifyPatch(base, bad, async () =>
    result(++runs === 1 ? 'a\n\nc\n' : 'PASSED\n'),
  )
  assert.equal(
    (
      await inspectRepair(
        selection({ patch: bad, evidence: JSON.stringify(failed) }),
      )
    ).evidence.passed,
    false,
  )
  await assert.rejects(
    inspectRepair(
      selection({ patch: patch.replace('filter.sh', 'expected.txt') }),
    ),
    /patch.json/,
  )
  await assert.rejects(
    inspectRepair(
      selection({ failure: failure.replace('filter.sh', 'changed.sh') }),
    ),
    /failure.json/,
  )
})

test('a reduced case must keep a smaller, contiguous set of paired rows and the exact original script', async () => {
  for (const selectionFiles of [
    original,
    files('2  b\n', 'a\n'),
    files('2  b\n', 'b\n', 'echo PASSED\n'),
    files('1 a\n3 c\n', 'a\nc\n'),
    files('2  b', 'b'),
    files('2  b\n', 'b\nc\n'),
  ]) {
    const reduced = await createBundle('filter', selectionFiles, result('\n'))
    await assert.rejects(inspectRepair(selection({ reduced })), /reduced.json/)
  }
  for (const output of [result('b\n'), result('\n', 1)]) {
    const reduced = await createBundle('filter', files('2  b\n', 'b\n'), output)
    await assert.rejects(inspectRepair(selection({ reduced })), /reduced.json/)
  }
})
