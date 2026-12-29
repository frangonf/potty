import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadWasm } from '../dist/runtime/packages/sidecar/vt.mjs'
import type { CreateTerminal } from '../packages/sidecar/src/types.ts'
import { history, reduceInputs, stateDigest } from './command-checkpoints.ts'

const bytes = (value: string) => new TextEncoder().encode(value)
const record = (ordinal: number, imageBytes = 16) => ({
  ordinal,
  image: new Uint8Array(imageBytes),
  output: bytes('a'),
  files: [{ path: 'f', bytes: bytes('b') }],
  digest: 'c',
})

test('in-memory checkpoint history evicts by count and payload bytes and rejects oversized replacements', () => {
  const saved = history(64)
  for (let i = 1; i <= 3; i++) saved.put(record(i))
  assert.deepEqual(saved.put(record(4)), {
    retainedBytes: 60,
    count: 3,
    evicted: 1,
  })
  assert.throws(() => saved.get(1), /evicted/)
  assert.throws(() => saved.put(record(4)), /order/)
  assert.throws(() => saved.put(record(5, 61)), /budget/)
  const large = new Uint8Array(1000)
  assert.throws(
    () => saved.put({ ...record(5), image: large.subarray(0, 1) }),
    /budget/,
  )
  assert.equal(saved.get(2).ordinal, 2)
  assert.deepEqual(saved.put(record(5, 60)), {
    retainedBytes: 64,
    count: 1,
    evicted: 3,
  })
  assert.throws(() => saved.get(4), /evicted/)
  assert.equal(saved.get(5).ordinal, 5)
})

test('command reduction retains steps needed together and rechecks every removal', async () => {
  const steps = ['noise', 'a', 'b', 'idle', 'c', 'd']
  const reduced = await reduceInputs(
    steps,
    async (candidate) => candidate.includes('a') && candidate.includes('d'),
  )
  assert.deepEqual(reduced, ['a', 'd'])
  assert.deepEqual(steps, ['noise', 'a', 'b', 'idle', 'c', 'd'])
  assert.deepEqual(await reduceInputs(steps, async () => false), steps)
})

test('Ghostty replay preserves a split OSC boundary, styled cells and mounted bytes across observation times', async () => {
  const create = (await loadWasm()).createTerminal as CreateTerminal
  const grid = { cols: 40, rows: 6, scrollbackLimit: 0 }
  const live = create(grid),
    replay = create(grid)
  const output = bytes('\x1b]133;C\x07\x1b[32mready\x1b[0m\r\n\x1b]133;D;1\x07')
  const files = record(1).files
  try {
    for (const byte of output) live.feed(Uint8Array.of(byte))
    replay.feed(output)
    const source = live.snapshot()
    const frame = replay.snapshot()
    const command = frame.commands?.at(-1)
    assert.ok(command?.outcome === 'failed' && command.exitCode === 1)
    const digest = stateDigest(source, files)
    command.startedAt++
    assert.equal(stateDigest(frame, files), digest)
    assert.notEqual(stateDigest(frame, []), digest)
    assert.notEqual(
      stateDigest(frame, [{ path: 'f', bytes: bytes('z') }]),
      digest,
    )
    assert.notEqual(stateDigest({ ...frame, cells: [] }, files), digest)
    assert.notEqual(stateDigest({ ...frame, commands: [] }, files), digest)
    assert.notEqual(stateDigest({ ...frame, cursorCol: 1 }, files), digest)
  } finally {
    live.dispose()
    replay.dispose()
  }
})
