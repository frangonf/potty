import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { loadWasm } from '../dist/runtime/packages/sidecar/vt.mjs'
import { reduceFilter as reduce } from '../dist/runtime/packages/session/reduce.mjs'
import * as inputs from '../dist/runtime/packages/protocol/files.mjs'
import type { CreateTerminal } from '../packages/sidecar/src/types.ts'
import {
  bytes,
  createProbe,
  file,
  recipe,
  seed,
  steps,
} from './checkpoint-session.ts'
export { history, stateDigest } from './checkpoint-session.ts'

const reduceFilter =
  reduce as typeof import('../packages/session/src/reduce.ts').reduceFilter
const { runtimeFiles } =
  inputs as typeof import('../packages/protocol/src/files.ts')

// Greedily drop whole blocks, then single inputs. Every accepted change must
// have reproduced the original failure in a fresh guest.
export async function reduceInputs<T>(
  steps: readonly T[],
  reproduces: (candidate: T[]) => Promise<boolean>,
) {
  let kept = steps.slice()
  for (let n = 2 ** Math.floor(Math.log2(kept.length)); n >= 1; n /= 2) {
    for (let i = 0; i + n <= kept.length;) {
      const candidate = kept.slice(0, i).concat(kept.slice(i + n))
      if (await reproduces(candidate)) kept = candidate
      else i += n
    }
  }
  return kept
}

function memory() {
  const { rss, heapUsed, arrayBuffers } = process.memoryUsage()
  return {
    rssKiB: Math.round(rss / 1024),
    heapKiB: Math.round(heapUsed / 1024),
    arrayBuffersKiB: Math.round(arrayBuffers / 1024),
  }
}

async function experiment() {
  const kernel = readFileSync(
    new URL(import.meta.resolve('unkernel/unkernel.wasm')),
  )

  const create = (await loadWasm()).createTerminal as CreateTerminal
  const { run, sequence } = createProbe(kernel, create, {
    memory,
    async observe(stage) {
      // Diagnostic only. Give the raw snapshot a chance to become
      // unreachable before measuring retained memory.
      if (stage === 'save' && globalThis.gc) {
        await setImmediate()
        globalThis.gc()
        return { afterGc: memory() }
      }
      return {}
    },
  })
  const { actual: failed, report } = await sequence()
  // An absent result also fails the shell check. Require the exact output
  // to reject that false positive when removing blocks of PTY inputs.
  const actual = Buffer.from(failed)
  assert.ok(actual.equals(Buffer.from('a\n\nc\n')))
  let commandTrials = 0
  const kept = await reduceInputs(steps.slice(0, -1), async (inputs) => {
    commandTrials++
    const candidate = await run([...inputs, 'check'], seed)
    return (
      candidate.code === 1 &&
      !!candidate.actual &&
      actual.equals(candidate.actual)
    )
  })
  assert.deepEqual(kept, ['filter'])
  const reduced = await reduceFilter(recipe, actual, async (files) => {
    const result = await run(kept, runtimeFiles('filter', files))
    assert.ok(result.actual)
    return { exitCode: result.code, stdout: result.actual }
  })
  assert.ok(reduced)
  const remaining = runtimeFiles('filter', reduced.files)
  const minimal: (typeof steps)[number][] = [...kept, 'check']
  assert.ok(Buffer.from(remaining[1]!.bytes).equals(Buffer.from('2  b\n')))
  for (let i = 0; i < 2; i++) {
    const repeated = await run(minimal, remaining)
    assert.equal(repeated.code, 1)
    assert.deepEqual(repeated.actual, reduced.result.stdout)
  }
  const control = await run(minimal, [
    remaining[0]!,
    file('input.txt', '2 b\n'),
  ])
  assert.equal(control.code, 0)
  assert.deepEqual(control.actual, reduced.files[2]!.bytes)
  const reduction = {
    commandTrials,
    fileTrials: reduced.runs,
    confirmations: 2,
    original: {
      commands: steps.length,
      files: seed.length,
      bytes: bytes(seed),
      code: 1,
    },
    reduced: {
      commands: minimal.length,
      files: remaining.length,
      bytes: bytes(remaining),
      code: 1,
    },
    correctedCode: control.code,
  }
  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    ...report,
    reduction,
    peakRssKiB: process.resourceUsage().maxRSS,
  }
}

if (import.meta.main) {
  assert.equal(process.argv.length, 2, 'This experiment takes no arguments')
  const timer = setTimeout(() => {
    throw Error('Synthetic guest timed out')
  }, 60000)
  try {
    console.log(JSON.stringify(await experiment(), null, 2))
  } finally {
    clearTimeout(timer)
  }
}
