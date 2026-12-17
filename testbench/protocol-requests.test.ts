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
  // A TypeError from processing malformed input is a validator bug.
  assert.throws(() => wire.validateRequest(message), { name: 'Error' })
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
  invalid({ ...spawn, argv: ['/bin/true'], capture: false })
  invalid({ ...spawn, argv: ['/bin/true', []] })
  invalid({ ...spawn, argv: 'abc' })
})
