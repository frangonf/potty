import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { canvasHarness } from './canvas.mjs'
import core from '../dist/runtime/packages/client-core/terminal.cjs'
import type { Snapshot, TerminalInput } from '../packages/protocol/src/index.ts'

const { mountTerminal } =
  core as typeof import('../packages/client-core/src/terminal.ts').default
type Node = {
  value: string
  children: Node[]
  listeners: Record<string, (event: unknown) => void>
}

function mounted() {
  const { doc } = canvasHarness()
  const clipboard = Promise.withResolvers<string>()
  const gate = { allow: true, reads: 0 }
  Object.assign(doc.defaultView, {
    navigator: {
      clipboard: {
        readText: () => {
          gate.reads++
          return clipboard.promise
        },
      },
    },
  })
  let commandId: string | undefined
  const root = doc.createElement('div') as unknown as Node
  const sent: TerminalInput[] = []
  const screen = mountTerminal(
    root as unknown as HTMLElement,
    (action) => {
      if (!gate.allow) return false
      sent.push(action)
    },
    { commandId: () => commandId },
  )
  const [canvas, input] = root.children[0]!.children[1]!.children
  const base = {
    stopPropagation() {},
    preventDefault() {},
    button: 0,
    offsetX: 0,
    offsetY: 3,
  }
  const fire = (name: string, props: object = {}) =>
    input!.listeners[name]!({ ...base, ...props })
  const mouse = (name: string) => canvas!.listeners[name]!(base)
  return {
    screen,
    clipboard,
    gate,
    sent,
    input: input!,
    fire,
    mouse,
    set: (id?: string) => {
      commandId = id
    },
  }
}

test('deferred clipboard reads stay with the command that requested them', async () => {
  for (const [from, to] of [
    ['1', '1'],
    ['1', '2'],
    ['1', undefined],
    [undefined, '2'],
    [undefined, undefined],
  ]) {
    const f = mounted()
    await setImmediate() // Finish the initial font measurement and resize.
    f.sent.length = 0
    f.set(from)
    f.fire('keydown', { key: 'Insert', shiftKey: true })
    f.set(to)
    f.clipboard.resolve('selected')
    await setImmediate()
    assert.deepEqual(
      f.sent,
      from === to ? [{ type: 'paste', text: 'selected' }] : [],
    )
    f.screen.dispose()
  }
})
test('focus loss and a new view cannot turn held shortcuts or keys into fresh input', async () => {
  const f = mounted()
  await setImmediate()
  const key = { code: 'KeyX', key: 'x' }
  const paste = { key: 'Insert', shiftKey: true }
  f.set('1')
  f.fire('keydown', key)
  f.fire('keydown', paste)
  f.fire('blur')
  f.set('2')
  f.fire('focus')
  f.sent.length = 0
  f.fire('keydown', { ...key, repeat: true })
  f.fire('keyup', key)
  f.fire('keydown', { ...paste, repeat: true })
  f.fire('keydown', { key: 'v', shiftKey: true, ctrlKey: true, repeat: true })
  f.clipboard.resolve('selected')
  await setImmediate()
  assert.equal(f.sent.length, 0)
  assert.equal(f.gate.reads, 1)
  f.fire('keydown', key)
  f.fire('keydown', { ...key, repeat: true })
  f.fire('keyup', key)
  assert.deepEqual(
    f.sent.map((m) => m.type === 'key' && m.action),
    ['press', 'repeat', 'release'],
  )
  f.screen.dispose()
})

test('only an accepted press can authorize a repeat or a release', () => {
  const f = mounted()
  const key = { code: 'KeyX', key: 'x' }
  f.set('1')
  f.gate.allow = false
  f.fire('keydown', key)
  f.gate.allow = true
  f.fire('keydown', { ...key, repeat: true })
  f.fire('keyup', key)
  assert.equal(f.sent.length, 0)
  f.fire('keydown', key)
  f.gate.allow = false
  f.fire('keydown', { ...key, repeat: true })
  f.gate.allow = true
  f.fire('keyup', key)
  assert.deepEqual(
    f.sent.map((m) => m.type === 'key' && m.action),
    ['press', 'release'],
  )
  f.screen.dispose()
})

test('physical modifiers reach the encoder and releases use the current modifier state', () => {
  const f = mounted()
  const shift = { key: 'Shift', code: 'ShiftRight' }
  const left = { key: 'ArrowLeft', code: 'ArrowLeft' }
  f.fire('keydown', {
    ...shift,
    shiftKey: true,
    preventDefault() {
      assert.fail('native modifier')
    },
  })
  f.fire('keydown', { ...left, shiftKey: true })
  f.fire('keydown', { ...left, shiftKey: true, repeat: true })
  f.fire('keyup', shift)
  f.fire('keyup', left)
  assert.deepEqual(
    f.sent.map((m) => m.type === 'key' && [m.code, m.action, m.mods]),
    [
      ['ShiftRight', 'press', 1],
      ['ArrowLeft', 'press', 1],
      ['ArrowLeft', 'repeat', 1],
      ['ShiftRight', 'release', 0],
      ['ArrowLeft', 'release', 0],
    ],
  )
  f.screen.dispose()
})

test('IME commits once, cancellation discards preedit and composing shortcuts stay local', () => {
  const f = mounted()
  f.fire('compositionstart')
  f.input.value = 'draft'
  f.fire('input', { isComposing: true })
  f.fire('keydown', { key: 'Insert', shiftKey: true, isComposing: true })
  f.fire('keydown', { key: 'Enter' })
  f.fire('compositionend', { data: '' })
  assert.equal(f.input.value, '')
  assert.equal(f.gate.reads, 0)
  assert.deepEqual(f.sent, [])
  f.fire('compositionstart')
  f.input.value = 'preedit'
  f.fire('input', { isComposing: true })
  f.fire('compositionend', { data: '状態' })
  f.fire('input', { isComposing: false, data: '状態' })
  assert.deepEqual(f.sent, [{ type: 'input', text: '状態' }])
  f.screen.dispose()
})

test('held keys, pending composition and pointer drags cannot spill into a later command', () => {
  const f = mounted()
  f.set('1')
  const frame: Snapshot = {
    cols: 10,
    rows: 4,
    cursorRow: 0,
    cursorCol: 0,
    cursorVisible: true,
    isAltScreen: false,
    mouseTracking: true,
    cells: [],
    visibleLines: [],
  }
  f.screen.render(frame)
  f.gate.allow = false
  f.mouse('pointerdown')
  f.gate.allow = true
  f.mouse('pointerup')
  assert.equal(f.sent.length, 0)
  f.mouse('pointerdown')
  const key = { code: 'KeyX', key: 'x' }
  f.fire('keydown', key)
  f.fire('compositionstart')
  f.input.value = '字'
  f.fire('input', { isComposing: true })
  assert.deepEqual(
    f.sent.map((m) => m.type),
    ['mouse', 'key'],
  )
  f.sent.length = 0
  f.set('2')
  f.fire('keydown', { ...key, repeat: true })
  f.fire('keyup', key)
  f.fire('compositionend')
  f.fire('input', { isComposing: false })
  f.mouse('pointermove')
  f.mouse('pointerup')
  assert.equal(f.sent.length, 0)
  assert.equal(f.input.value, '')
  f.fire('keydown', key)
  f.fire('keyup', key)
  f.fire('compositionstart')
  f.input.value = 'fresh'
  f.fire('compositionend')
  f.mouse('pointerdown')
  f.mouse('pointerup')
  assert.deepEqual(
    f.sent.map((m: TerminalInput) => m.type),
    ['key', 'key', 'input', 'mouse', 'mouse'],
  )
  f.screen.dispose()
})
