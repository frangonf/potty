import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Writable } from 'node:stream'
import { setImmediate } from 'node:timers/promises'
import wire from '../../../dist/runtime/packages/protocol/wire.cjs'
import { createOutput } from '../../../dist/runtime/packages/sidecar/output.mjs'

test('blocked output retains only the newest full snapshot and sends it once on drain', async () => {
  const frames = [],
    completions = []
  const stream = new Writable({
    highWaterMark: 1,
    write(chunk, encoding, done) {
      frames.push(JSON.parse(chunk))
      completions.push(done)
    },
  })
  const output = createOutput(stream)
  output.snapshot({
    type: 'snapshot',
    sequence: 1,
    snapshot: { text: 'first' },
  })
  const queued = stream.writableLength
  for (let sequence = 2; sequence <= 100; sequence++)
    output.snapshot({
      type: 'snapshot',
      sequence,
      snapshot: { text: 'current ' + sequence },
    })
  assert.equal(stream.writableLength, queued)
  assert.equal(frames.length, 1)
  completions.shift()()
  await setImmediate()
  assert.deepEqual(
    frames.map((f) => f.sequence),
    [1, 100],
  )
  assert.equal(frames[1].snapshot.text, 'current 100')
  completions.shift()()
  await setImmediate()
  assert.equal(frames.length, 2, 'drain must not repeat an idle snapshot')
  stream.destroy()
})

test('a blocked final snapshot reaches the client before its session exit', async () => {
  const frames = [],
    completions = []
  const stream = new Writable({
    highWaterMark: 1,
    write(chunk, encoding, done) {
      frames.push(JSON.parse(chunk))
      completions.push(done)
    },
  })
  const output = createOutput(stream)
  output.snapshot({ type: 'snapshot', sequence: 1 })
  output.snapshot({ type: 'snapshot', sequence: 2, text: 'final screen' })
  const finished = output.finish({ type: 'exit', exitCode: 0 })
  completions.shift()()
  await setImmediate()
  assert.deepEqual(
    frames.map((m) => m.type),
    ['snapshot', 'snapshot'],
  )
  assert.equal(frames[1].text, 'final screen')
  completions.shift()()
  await finished
  assert.deepEqual(
    frames.map((m) => m.type),
    ['snapshot', 'snapshot', 'exit'],
  )
  completions.shift()()
  stream.destroy()
})

test('oversized output and a control-message flood disconnect only the bounded writer', () => {
  const stream = () => new Writable({ highWaterMark: 1, write() {} })
  const large = stream()
  createOutput(large).send({ text: 'x'.repeat(wire.MAX_FRAME_BYTES) })
  assert.equal(large.destroyed, true)
  const flooded = stream()
  const output = createOutput(flooded)
  for (let i = 0; i < 150; i++) output.send({ text: 'x'.repeat(65536) })
  assert.equal(flooded.destroyed, true)
})
