import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { canvasHarness } from './canvas.mjs'

test('browser code mounts and validates a frame without Node or Obsidian globals', () => {
  function load(path) {
    const module = { exports: {} }
    const source = readFileSync(
      new URL('../dist/runtime/packages/' + path, import.meta.url),
      'utf8',
    )
    runInNewContext(
      source,
      { module, TextEncoder, TextDecoder },
      { filename: path, timeout: 1000 },
    )
    return module.exports
  }
  const wire = load('protocol/wire.cjs')
  const core = load('client-core/terminal.cjs')
  const h = canvasHarness()
  const container = h.doc.createElement('div')
  const screen = core.mountTerminal(container, (message) => {
    wire.validateRequest(message)
    h.sent.push(message)
  })
  screen.resize()
  assert.equal(h.sent[0].cols, 10)
  const frame = {
    cols: 10,
    rows: 4,
    cursorVisible: false,
    cursorRow: 0,
    cursorCol: 0,
    isAltScreen: false,
    visibleLines: [{ row: 0, text: 'OK' }],
    cells: [
      { row: 0, col: 0, text: 'O', width: 1 },
      { row: 0, col: 1, text: 'K', width: 1 },
    ],
  }
  wire.validateSnapshot(frame)
  screen.render(frame)
  assert.equal(
    h.calls
      .filter((c) => c.op === 'text')
      .map((c) => c.text)
      .join(''),
    'OK',
  )
  screen.dispose()
})

test('private TypeScript entries load the same wire contract and runtime implementations', async () => {
  const protocol = await import('../packages/protocol/src/index.ts')
  const client = await import('../packages/client-core/src/index.ts')
  const sidecar = await import('../packages/sidecar/src/index.ts')
  const host = await import('../apps/obsidian/src/index.ts')
  const request = client.keyEvent({ key: 'ArrowUp' })
  protocol.validateRequest(request)
  assert.throws(() => protocol.validateRequest({ ...request, mods: 999 }))
  assert.equal(typeof host.createPlugin, 'function')
  assert.equal(typeof sidecar.startManager, 'function')
})
