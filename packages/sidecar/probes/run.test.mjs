import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runProbe } from './run.mjs'

test('runner launches the requested runtime in Node mode and reports native results', () => {
  const result = runProbe(process.execPath)
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.exitCode, 0)
  assert.equal(result.report.runtime.executable, process.execPath)
  assert.equal(result.report.runtime.runAsNode, true)
  assert.equal(
    result.report.snapshot.visibleLines[0].text.trimEnd(),
    'Potty café 界',
  )
})

function executableFixture(t, script) {
  const directory = mkdtempSync(join(tmpdir(), 'potty-runtime-test-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const executable = join(directory, 'runtime')
  writeFileSync(executable, `#!/bin/sh\n${script}\n`, { mode: 0o700 })
  return executable
}

test('a runtime that ignores Node mode is a reported failure, not a JSON crash', (t) => {
  const executable = executableFixture(t, "printf 'not a node runtime\\n'")
  const result = runProbe(executable)
  assert.equal(result.ok, false)
  assert.equal(result.exitCode, 0)
  assert.match(result.error, /JSON probe report/)
  assert.equal(result.stdout, 'not a node runtime\n')
  assert.equal(result.report, null)
})

test('a missing runtime is reported without falling back to the development Node', () => {
  const result = runProbe('/potty-missing-runtime/node')
  assert.equal(result.ok, false)
  assert.equal(result.errorCode, 'ENOENT')
  assert.match(result.error, /ENOENT/)
  assert.equal(result.report, null)
})

test('CLI emits JSON and exits unsuccessfully when the requested runtime is unavailable', () => {
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL('./run.mjs', import.meta.url)),
      '/potty-missing-runtime/node',
    ],
    { encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL' },
  )
  assert.equal(result.status, 1, result.stderr)
  const report = JSON.parse(result.stdout)
  assert.equal(report.ok, false)
  assert.equal(report.errorCode, 'ENOENT')
})

test('a hung runtime is killed at the deadline and reported as a failure', (t) => {
  const executable = executableFixture(t, 'exec /bin/sleep 60')
  const result = runProbe(executable, 100)
  assert.equal(result.ok, false)
  assert.equal(result.errorCode, 'ETIMEDOUT')
  assert.equal(result.signal, 'SIGKILL')
})

test('a nonzero runtime exit cannot be reported as success even with an ok payload', (t) => {
  const executable = executableFixture(t, `printf '{"ok":true}'; exit 7`)
  const result = runProbe(executable)
  assert.equal(result.ok, false)
  assert.equal(result.exitCode, 7)
})

test('CLI defaults to its current runtime and emits a successful JSON report', () => {
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('./run.mjs', import.meta.url))],
    { encoding: 'utf8', timeout: 20_000, killSignal: 'SIGKILL' },
  )
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(result.stdout)
  assert.equal(report.ok, true)
  assert.equal(report.report.runtime.executable, process.execPath)
})
