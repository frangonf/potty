import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { release } from 'node:os'

// A short-lived feasibility probe, not a sidecar entry point or a user's shell.
const report = {
  ok: false,
  runtime: {
    executable: process.execPath,
    runAsNode: process.env.ELECTRON_RUN_AS_NODE === '1',
    node: process.versions.node,
    electron: process.versions.electron ?? null,
    modules: process.versions.modules,
    napi: process.versions.napi,
    platform: process.platform,
    arch: process.arch,
    osRelease: release(),
  },
}

try {
  const require = createRequire(import.meta.url)
  const { loadWasm } =
    await import('../../../dist/runtime/packages/sidecar/vt.mjs')
  const { spawn } = require('@lydell/node-pty')
  const { createTerminal, version } = await loadWasm(process.env.POTTY_VT_WASM)
  report.engine = { kind: 'wasm', version }
  report.pty = {
    packageVersion: JSON.parse(
      readFileSync(
        join(dirname(require.resolve('@lydell/node-pty')), 'package.json'),
        'utf8',
      ),
    ).version,
    outputType: 'buffer',
    bytes: 0,
  }
  assert.notEqual(
    process.platform,
    'win32',
    'This probe requires a Unix /bin/sh',
  )

  const terminal = createTerminal({ cols: 40, rows: 6, scrollbackLimit: 0 })
  let pty
  let timer
  let exited = false
  try {
    pty = spawn(
      '/bin/sh',
      ['-c', "printf '\\033[1mPotty café 界\\033[0m\\r\\n'"],
      {
        cols: 40,
        rows: 6,
        encoding: null,
        cwd: '/tmp',
        env: {
          PATH: '/usr/bin:/bin',
          TERM: 'xterm-256color',
          LANG: 'en_US.UTF-8',
        },
      },
    )
    await new Promise((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('PTY probe timed out after 5 seconds')),
        5_000,
      )
      pty.onData((data) => {
        try {
          assert.ok(
            Buffer.isBuffer(data),
            'PTY did not provide byte output with encoding: null',
          )
          report.pty.bytes += data.length
          terminal.feed(data)
        } catch (error) {
          reject(error)
        }
      })
      pty.onExit(({ exitCode, signal }) => {
        exited = true
        report.pty.exitCode = exitCode
        report.pty.signal = signal
        resolve()
      })
    })
    assert.equal(report.pty.exitCode, 0, 'Probe shell failed')
    assert.ok(report.pty.bytes > 0, 'PTY produced no bytes')
    report.snapshot = terminal.snapshot({ includeCells: true })
    assert.equal(
      report.snapshot.visibleLines[0].text.trimEnd(),
      'Potty café 界',
    )
    assert.equal(
      report.snapshot.cells.find((cell) => cell.row === 0 && cell.col === 0)
        .bold,
      true,
    )
    report.ok = true
  } finally {
    clearTimeout(timer)
    if (pty && !exited) pty.kill('SIGKILL')
    terminal.dispose()
  }
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error)
  process.exitCode = 1
}

console.log(JSON.stringify(report, null, 2))
