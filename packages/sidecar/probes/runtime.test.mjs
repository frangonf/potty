import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const probe = fileURLToPath(new URL('./runtime.mjs', import.meta.url))

test('runtime probe feeds actual PTY bytes into a full Ghostty snapshot', () => {
  const result = spawnSync(process.execPath, [probe], {
    encoding: 'utf8',
    timeout: 15_000,
    killSignal: 'SIGKILL',
  })
  assert.equal(result.error, undefined)
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const report = JSON.parse(result.stdout)
  assert.equal(report.ok, true)
  assert.equal(report.runtime.node, process.versions.node)
  assert.equal(report.runtime.arch, process.arch)
  assert.equal(report.pty.outputType, 'buffer')
  assert.equal(report.pty.exitCode, 0)
  assert.ok(report.pty.bytes > 0)
  assert.equal(report.snapshot.cols, 40)
  assert.equal(report.snapshot.rows, 6)
  assert.equal(report.snapshot.visibleLines[0].text.trimEnd(), 'Potty café 界')
  assert.equal(
    report.snapshot.cells.find((cell) => cell.row === 0 && cell.col === 0).bold,
    true,
  )
  assert.deepEqual(report.engine, {
    kind: 'wasm',
    version: process.env.POTTY_VT_WASM ? '1.1.0' : '1.0.2',
  })
})

test('runtime probe reports missing dependencies as JSON and exits with failure', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'potty-runtime-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const isolatedProbe = join(directory, 'runtime.mjs')
  copyFileSync(probe, isolatedProbe)
  const result = spawnSync(process.execPath, [isolatedProbe], {
    env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' },
    encoding: 'utf8',
    timeout: 15_000,
    killSignal: 'SIGKILL',
  })
  assert.equal(result.status, 1, result.stderr)
  const report = JSON.parse(result.stdout)
  assert.equal(report.ok, false)
  assert.match(report.error, /Cannot find module .*vt\.mjs/)
  assert.equal(report.runtime.node, process.versions.node)
})
