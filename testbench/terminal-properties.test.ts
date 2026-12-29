import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fc from 'fast-check'
import { generation } from './generation.ts'
import core from '../dist/runtime/packages/client-core/terminal.cjs'
import runtime from '../dist/runtime/packages/protocol/wire.cjs'

const wire: typeof import('../packages/protocol/src/wire.ts').default = runtime
const keyEvent: typeof import('../packages/client-core/src/terminal.ts').default.keyEvent =
  core.keyEvent

const input = fc.record({
  code: fc.constantFrom('KeyA', 'Digit9', 'Space', 'Comma'),
  key: fc.string({ unit: 'binary', minLength: 1, maxLength: 1 }),
  repeat: fc.boolean(),
  altKey: fc.boolean(),
  ctrlKey: fc.boolean(),
  shiftKey: fc.boolean(),
})

test('printable key events preserve Unicode scalars, modifiers and repeats on the wire', () => {
  return fc.assert(
    fc.property(input, (event) => {
      const key = keyEvent(event)
      assert.ok(key)
      wire.validateRequest(key)
      assert.equal(key.code, event.code)
      assert.equal(key.action, event.repeat ? 'repeat' : 'press')
      assert.equal(key.text, event.ctrlKey ? undefined : event.key)
      assert.equal(
        key.mods,
        Number(event.shiftKey) +
          2 * Number(event.ctrlKey) +
          4 * Number(event.altKey),
      )
    }),
    generation(0x6b657973, 200),
  )
})

test('composition, dead keys and system shortcuts do not send terminal keys', () => {
  return fc.assert(
    fc.property(input, (event) => {
      for (const override of [
        { isComposing: true },
        { keyCode: 229 },
        { key: 'Dead' },
        { key: 'Process' },
        { metaKey: true },
        { getModifierState: (name: string) => name === 'AltGraph' },
      ])
        assert.equal(keyEvent({ ...event, ...override }), null)
    }),
    generation(0x696d6521),
  )
})
