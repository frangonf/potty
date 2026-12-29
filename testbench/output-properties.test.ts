import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import * as fc from 'fast-check'
import wire from '../dist/runtime/packages/protocol/wire.cjs'
import { createOutput } from '../dist/runtime/packages/sidecar/output.mjs'
import { generation } from './generation.ts'

// A write is accepted even when it returns false. The next drain allows
// another write. Tests control the drain schedule independently of the OS.
class Sink extends EventEmitter {
  destroyed = false
  writableEnded = false
  writableLength = 0
  ready = true
  frames: string[] = []
  write(value: string) {
    this.frames.push(value)
    return this.ready
  }
  destroy() {
    this.destroyed = true
    this.emit('close')
  }
}

test('a write includes the newline in both UTF-8 byte budgets and reports refusal', () => {
  const message = { text: '界' }
  const frame = JSON.stringify(message) + '\n'
  const remaining =
    wire.MAX_FRAME_BYTES + wire.MAX_REQUEST_BYTES - Buffer.byteLength(frame)
  for (const extra of [-1, 0, 1]) {
    const s = new Sink()
    s.writableLength = remaining + extra
    const output = createOutput(s)
    assert.equal(output.send(message), extra <= 0)
    assert.equal(s.destroyed, extra > 0)
    assert.deepEqual(s.frames, extra <= 0 ? [frame] : [])
  }
  for (const state of ['destroyed', 'writableEnded'] as const) {
    const s = new Sink()
    s[state] = true
    assert.equal(createOutput(s).send(message), false)
    assert.deepEqual(s.frames, [])
  }
  const s = new Sink()
  const output = createOutput(s)
  const text =
    'x'.repeat(wire.MAX_FRAME_BYTES - Buffer.byteLength(frame)) + '界'
  assert.equal(output.send({ text }), true)
  assert.equal(output.send({ text: text + 'x' }), false)
  assert.equal(s.destroyed, true)
})

test('drains publish the latest pending frame once and completion follows it or is cancelled', () =>
  fc.assert(
    fc.property(
      fc.array(fc.constantFrom('snapshot', 'drain', 'block', 'clear'), {
        maxLength: 40,
      }),
      fc.boolean(),
      fc.constantFrom('drain', 'clear', 'close'),
      async (actions, ready, end) => {
        const s = new Sink(),
          output = createOutput(s)
        s.ready = ready
        let blocked = false,
          seq = 0,
          pending: number | undefined
        const seen: (number | string)[] = []
        function check() {
          assert.deepEqual(
            s.frames.map((frame) => JSON.parse(frame).id),
            seen,
          )
        }
        for (const action of ['snapshot', ...actions, 'snapshot', 'snapshot']) {
          if (action === 'snapshot') {
            output.snapshot({ id: ++seq })
            if (blocked) pending = seq
            else {
              seen.push(seq)
              blocked = !s.ready
            }
          } else if (action === 'clear') {
            output.clear()
            pending = undefined
          } else {
            s.ready = action === 'drain'
            s.emit('drain')
            blocked = pending !== undefined && !s.ready
            if (pending !== undefined) seen.push(pending)
            pending = undefined
          }
          check()
        }
        let settled = false
        if (end === 'close' && ready) s.destroy()
        output.finish({ id: 'exit' }).then(() => {
          settled = true
        })
        if (!blocked && !s.destroyed) seen.push('exit')
        await Promise.resolve()
        assert.equal(settled, !blocked || s.destroyed)
        check()
        if (end === 'drain') {
          s.ready = true
          s.emit('drain')
          if (pending !== undefined) seen.push(pending)
          if (blocked) seen.push('exit')
        } else if (end === 'clear') output.clear()
        else s.destroy()
        await Promise.resolve()
        assert.equal(settled, true)
        s.emit('drain')
        check()
      },
    ),
    generation(0x64726169),
  ))
