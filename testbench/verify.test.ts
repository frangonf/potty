import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createBundle,
  parseBundle,
} from '../dist/runtime/packages/protocol/bundle.mjs'
import { digest } from '../dist/runtime/packages/protocol/files.mjs'
import { createPatch } from '../dist/runtime/packages/protocol/patch.mjs'
import * as runtime from '../dist/runtime/packages/session/verify.mjs'

const { verifyPatch }: typeof import('../packages/session/src/verify.ts') =
  runtime

const encode = (value: string) => new TextEncoder().encode(value)
const files = ['exit 1\n', 'one\n', 'ONE\n'].map((value, i) => ({
  path: ['filter.sh', 'input.txt', 'expected.txt'][i]!,
  bytes: encode(value),
}))
const failure = { exitCode: 1, stdout: encode('') }
const success = { exitCode: 0, stdout: encode('ONE\n') }
const base = await parseBundle(await createBundle('filter', files, failure))
const patch = createPatch(base, 'tr a-z A-Z < "$1"\n')

test('a fresh baseline must fail identically before a candidate may run', async () => {
  let calls = 0
  const run = async () => {
    calls++
    return success
  }
  await assert.rejects(
    verifyPatch(base, patch.replace('filter.sh', 'expected.txt'), run),
  )
  assert.equal(calls, 0)
  await assert.rejects(verifyPatch(base, patch, run), /reproduce/)
  assert.equal(calls, 1)
  const passing = await parseBundle(
    await createBundle('filter', files, success),
  )
  await assert.rejects(
    verifyPatch(passing, createPatch(passing, 'exit 0'), run),
    /reproduce/,
  )
  assert.equal(calls, 2)
})

test('the evidence binds both runs and the exact proposal, independent of status messages', async () => {
  for (const candidate of [
    success,
    { ...success, stdout: encode('PASSED\n') },
    { ...success, exitCode: 1 },
  ]) {
    let calls = 0
    const proof = await verifyPatch(base, patch, async (selected) => {
      assert.deepEqual(selected.slice(1), files.slice(1))
      if (++calls === 1) {
        selected[1]!.bytes.fill(0)
        return failure
      }
      assert.notDeepEqual(selected[0], files[0])
      return candidate
    })
    assert.equal(calls, 2)
    // A filter proof must retain its original format for offline review.
    assert.equal(Object.hasOwn(proof, 'recipe'), false)
    assert.equal(Object.hasOwn(proof, 'baselineExitCode'), false)
    assert.equal(proof.base, base.id)
    assert.equal(proof.patchSha256, await digest(encode(patch)))
    assert.equal(proof.passed, candidate === success)
    assert.equal(proof.outputSha256, await digest(candidate.stdout))
    assert.deepEqual(base.files, files)
  }
})

test('a comparison replays only the reviewed bytes in distinct copies and ignores claimed success', async () => {
  const {
    verifyComparison,
  }: typeof import('../packages/session/src/verify.ts') =
    await import('../dist/runtime/packages/session/verify.mjs')
  const expected = { path: 'expected.txt', bytes: encode('A') }
  const original = [expected, { path: 'actual.txt', bytes: encode('X') }]
  const before = await parseBundle(await createBundle('cmp', original, failure))
  for (const replacement of ['A', 'B']) {
    const changed = [
      expected,
      { path: 'actual.txt', bytes: encode(replacement) },
    ]
    const patch = JSON.stringify({
      base: before.id,
      path: 'actual.txt',
      replacement,
      recipe: 'cmp',
      exitCode: 0,
    })
    const after = { exitCode: replacement === 'A' ? 0 : 1, stdout: encode('') }
    const candidate = await parseBundle(
      await createBundle('cmp', changed, after),
    )
    let runs = 0
    const proof = await verifyComparison(before, patch, async (selected) => {
      assert.deepEqual(selected, runs === 0 ? original : changed)
      for (const file of selected) file.bytes.fill(0)
      return ++runs === 1 ? failure : after
    })
    assert.equal(runs, 2)
    assert.deepEqual(proof, {
      version: 1,
      base: before.id,
      recipe: 'cmp',
      baselineExitCode: 1,
      patchSha256: await digest(encode(patch)),
      candidate: candidate.id,
      passed: replacement === 'A',
      exitCode: after.exitCode,
      outputSha256: await digest(encode('')),
    })
    assert.deepEqual(before.files, original)
    let attempts = 0
    await assert.rejects(
      verifyComparison(before, patch, async () => {
        attempts++
        return { exitCode: 0, stdout: encode('') }
      }),
      /Candidate skipped/,
    )
    assert.equal(attempts, 1)
  }
})
