import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { packageSdk } from '../packaging/sdk.mjs'
import { canvasHarness } from './canvas.mjs'

test('relocated browser SDK renders through an independent host without any app package', async (t) => {
  const base = mkdtempSync('/tmp/psdk-')
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const dir = join(base, 'sdk')
  packageSdk(dir)
  assert.throws(() => packageSdk(dir), /exists/i)
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json')))
  assert.equal(pkg.private, true)
  assert.equal(pkg.license, 'MIT')
  assert.match(readFileSync(join(dir, 'LICENSE'), 'utf8'), /^MIT License/)
  for (const name of readdirSync(dir).filter((name) => name.endsWith('.mjs'))) {
    assert.doesNotMatch(
      readFileSync(join(dir, name), 'utf8'),
      /require\(|from ['"]node:|from ['"]obsidian/,
    )
  }
  const sdk = await import(join(dir, 'index.mjs'))
  const h = canvasHarness()
  const node = h.doc.createElement('div')
  const screen = sdk.mountTerminal(node, (m) => {
    sdk.validateRequest(m)
    h.sent.push(m)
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
    visibleLines: [{ row: 0, text: '界' }],
    cells: [{ row: 0, col: 0, width: 2, text: '界' }],
  }
  sdk.validateSnapshot(frame)
  screen.render(frame)
  assert.ok(h.calls.some((c) => c.text === '界'))
  screen.dispose()
  assert.throws(() => sdk.validateSnapshot({ ...frame, cols: 0 }))
})
