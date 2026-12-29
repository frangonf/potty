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
    assert.equal(proof.base, base.id)
    assert.equal(proof.patchSha256, await digest(encode(patch)))
    assert.equal(proof.passed, candidate === success)
    assert.equal(proof.outputSha256, await digest(candidate.stdout))
    assert.deepEqual(base.files, files)
  }
})
