import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

type Sample = {
  ordinal: number
  count: number
  evicted: number
  saveMs: number
  payloadBytes: number
  retainedBytes: number
}
type Sequence<T extends Sample> = {
  bootMs: number
  maxEntries: number
  maxBytes: number
  samples: T[]
  restores: { code: number; firstCommandMs: number }[]
}

function measurement(n: number, min = 0) {
  assert(Number.isSafeInteger(n) && n >= min, 'Invalid checkpoint measurement')
  return n
}

// Both probes must retain the last three successful boundaries. Check
// accounting from independent payload lengths, without comparing VM bytes.
function summarize(run: Sequence<Sample>) {
  assert(run.maxEntries === 3 && run.maxBytes === 64 * 1024 * 1024)
  assert(run.samples.length === 10)
  const history: number[] = []
  for (const [i, sample] of run.samples.entries()) {
    assert(
      sample.ordinal === i + 1 &&
        sample.evicted === Number(i >= run.maxEntries),
    )
    if (history.length === run.maxEntries) history.shift()
    history.push(measurement(sample.payloadBytes, 1))
    assert(
      sample.count === history.length &&
        sample.retainedBytes <= run.maxBytes &&
        sample.retainedBytes === history.reduce((a, b) => a + b, 0),
    )
  }
  assert(
    run.restores.length === 2 &&
      run.restores[0]!.code === 0 &&
      run.restores[1]!.code === 1,
  )
  const saves = run.samples.map((s) => measurement(s.saveMs))
  return {
    bootMs: measurement(run.bootMs),
    saveMs: [Math.min(...saves), Math.max(...saves)],
    firstCommandMs: run.restores.map((r) => measurement(r.firstCommandMs)),
    maxRetainedBytes: Math.max(...run.samples.map((s) => s.retainedBytes)),
  }
}

export function checkpointSummary(
  node: Sequence<Sample> & { peakRssKiB: number },
  chromium: Sequence<Sample & { rendererRssKiB: number }> & {
    background: {
      rejected: { ordinal: number; skipped: string }[]
      resumedCode: number
    }
  },
) {
  const { rejected, resumedCode } = chromium.background
  assert(
    rejected.length === 2 &&
      rejected[0]!.ordinal === 2 &&
      rejected[0]!.skipped === 'files' &&
      rejected[1]!.ordinal === 4 &&
      rejected[1]!.skipped === 'output' &&
      resumedCode === 0,
  )
  return {
    node: { ...summarize(node), peakRssKiB: measurement(node.peakRssKiB, 1) },
    chromium: {
      ...summarize(chromium),
      maxSavedRendererRssKiB: Math.max(
        ...chromium.samples.map((s) => measurement(s.rendererRssKiB, 1)),
      ),
    },
  }
}

if (import.meta.main) {
  assert.equal(process.argv.length, 4)
  const read = (name: string) => JSON.parse(readFileSync(name, 'utf8'))
  console.log(
    'Offline checkpoints',
    JSON.stringify(
      checkpointSummary(read(process.argv[2]!), read(process.argv[3]!)),
    ),
  )
}
