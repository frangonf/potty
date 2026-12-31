import assert from 'node:assert/strict'
import { test } from 'node:test'
import runtime from '../dist/runtime/packages/protocol/wire.cjs'
import type { Request } from '../packages/protocol/src/index.ts'

const wire: typeof import('../packages/protocol/src/wire.ts').default = runtime
const spawn = { type: 'spawn', cols: 80, rows: 24 } as const

function valid(message: Request) {
  wire.validateRequest(message)
}

function invalid(message: unknown) {
  // Return a diagnostic to clients even for malformed input. A TypeError
  // from processing a bad field is a validator bug.
  assert.throws(() => wire.validateRequest(message), {
    name: 'Error',
    message: /\S/,
  })
}

test('hello requires an integer version and both identity strings', () => {
  const hello = {
    type: 'hello',
    version: wire.VERSION,
    vault: 'project',
    runId: 'synthetic',
  } as const
  valid(hello)
  for (const field of ['version', 'vault', 'runId'])
    invalid({ ...hello, [field]: null })
  invalid({ ...hello, version: 1.5 })
})

test('control requests require a string command and reject extra fields', () => {
  invalid({ type: ['list'] })
  invalid(null)
  assert.equal(wire.isRecord(42), false)
  for (const type of ['list', 'shutdown', 'detach', 'kill'] as const) {
    valid({ type })
    invalid({ type, text: 'extra' })
  }
})

test('attach, observe and transcript require a complete session ID', () => {
  const sessionId = 'a22147df-8ee8-44c8-be8e-3c919a51bd7a'
  for (const type of ['attach', 'observe', 'transcript'] as const) {
    valid({ type, sessionId })
    for (const id of ['x' + sessionId, sessionId + 'x', 'short', [sessionId]])
      invalid({ type, sessionId: id })
  }
})

test('spawn requires relative folder components and an absolute user shell path', () => {
  valid({ ...spawn, folder: 'notes/daily' })
  for (const folder of [null, '/a', 'a//b', 'a/../b', 'a/./b', 'a\0b'])
    invalid({ ...spawn, folder })

  // Each CJK character takes three bytes. Both paths are exactly 4096 bytes.
  const folder = '界'.repeat(1365) + 'a'
  valid({ ...spawn, folder })
  invalid({ ...spawn, folder: folder + 'x' })
  const executable = '/' + '界'.repeat(1365)
  valid({ ...spawn, profile: { mode: 'user', executable } })
  for (const path of [1, 'bin/sh', executable + 'x'])
    invalid({ ...spawn, profile: { mode: 'user', executable: path } })
})

test('spawn and rename use the same session name rules', () => {
  valid({ ...spawn, name: 'shell' })
  for (const name of [7, '  ', 'a\nb']) {
    invalid({ type: 'rename', name })
    invalid({ ...spawn, name })
  }
})

test('tasks require string arguments and only accept explicit capture opt-in', () => {
  valid({ ...spawn, argv: ['/bin/true'], capture: true })
  invalid({ ...spawn, capture: true })
  invalid({ ...spawn, argv: ['/bin/true'], capture: false })
  invalid({ ...spawn, argv: ['/bin/true', []] })
  // A bare absolute path is iterable and starts with a slash, just like argv[0].
  for (const argv of ['/bin/true', [null], null]) invalid({ ...spawn, argv })
})

test('only explicit tasks can ask the manager for a durable receipt', () => {
  const receiptId = 'a22147df-8ee8-44c8-be8e-3c919a51bd7a'
  const task = { ...spawn, argv: ['/bin/true'] }
  valid({ ...task, receiptId })
  invalid({ ...spawn, receiptId })
  for (const bad of [
    null,
    [receiptId],
    'auto',
    'a'.repeat(36),
    receiptId + 'x',
    'x' + receiptId,
    'A'.repeat(8) + receiptId.slice(8),
  ])
    invalid({ ...task, receiptId: bad })
})

test('key releases and single Unicode code points are valid terminal input', () => {
  const key = { type: 'key', action: 'press', code: 'KeyA', mods: 0 } as const
  valid({ ...key, text: '🌊' })
  for (const code of ['F1', 'F9', 'F10', 'F19', 'F20', 'F24'])
    valid({ ...key, code, action: 'release' })
  for (const code of ['xEnter', 'Enterx', 'F0', 'F25', ['Enter']])
    invalid({ ...key, code })
  for (const text of ['', 'aa', ['x']]) invalid({ ...key, text })
  for (const type of ['input', 'paste']) invalid({ type, text: null })
})

test('mouse coordinates and modifiers include both endpoints', () => {
  const mouse = {
    type: 'mouse',
    action: 'press',
    button: 'left',
    x: 239,
    y: 99,
    mods: 7,
  } as const
  valid({ ...mouse, x: 0, y: 0, mods: 0 })
  const buttons = ['none', 'left', 'middle', 'right', 'up', 'down'] as const
  for (const action of ['press', 'release', 'motion'] as const)
    for (const button of buttons) valid({ ...mouse, action, button })
  for (const change of [
    { x: -1 },
    { x: 240 },
    { y: -1 },
    { y: 100 },
    { mods: 8 },
    { button: 'extra' },
    { action: 'drag' },
  ])
    invalid({ ...mouse, ...change })
})

test('focus requires a boolean and scrolling accepts both directions', () => {
  for (const focused of [true, false]) valid({ type: 'focus', focused })
  invalid({ type: 'focus', focused: 1 })
  for (const delta of [-100, 0, 100]) valid({ type: 'scroll', delta })
  for (const delta of [-101, 101, 0.5]) invalid({ type: 'scroll', delta })
})

test('only resize and mouse requests can carry their bounded display measurements', () => {
  const view = {
    type: 'resize',
    cols: 240,
    rows: 100,
    cellWidth: 256,
    cellHeight: 256,
    foreground: '#aAbBcC',
    background: '#010203',
    visible: true,
  } as const
  valid(view)
  valid({ type: 'resize', cols: 2, rows: 2, visible: false })
  valid({ ...view, cellWidth: 1, cellHeight: 1 })
  invalid({ ...view, type: 'spawn' })
  for (const bad of [0, -1, 257, 1.5, '2', null, undefined]) {
    invalid({ ...view, cellWidth: bad })
    invalid({ ...view, cellHeight: bad })
  }
  for (const bad of [
    '#abcd',
    'red',
    '#000000;',
    '#000000\n',
    null,
    1,
    undefined,
  ]) {
    invalid({ ...view, foreground: bad })
    invalid({ ...view, background: bad })
  }
  invalid({ ...view, visible: 1 })
  const mouse = {
    type: 'mouse',
    action: 'motion',
    button: 'none',
    mods: 0,
    x: 239,
    y: 99,
    pixelX: 61439,
    pixelY: 25599,
  } as const
  valid(mouse)
  valid({ ...mouse, x: 0, y: 0, pixelX: 0, pixelY: 0 })
  for (const bad of [-1, 0.1, '1', null, undefined]) {
    invalid({ ...mouse, pixelX: bad })
    invalid({ ...mouse, pixelY: bad })
  }
  invalid({ ...mouse, pixelX: 61440 })
  invalid({ ...mouse, pixelY: 25600 })
  invalid({ ...mouse, cellHeight: 10 })
})
