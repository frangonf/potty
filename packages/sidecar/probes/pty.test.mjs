import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadWasm } from '../../../dist/runtime/packages/sidecar/vt.mjs'

const { spawn } = createRequire(import.meta.url)('@lydell/node-pty')
const { createTerminal } = await loadWasm(process.env.POTTY_VT_WASM)

test('a real shell receives PTY input and observes the resized grid', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'potty-pty-test-'))
  const terminal = createTerminal({ cols: 40, rows: 6, scrollbackLimit: 0 })
  let pty
  let exited = false
  let timer
  t.after(() => {
    clearTimeout(timer)
    try {
      if (pty && !exited) pty.kill('SIGKILL')
    } finally {
      terminal.dispose()
      rmSync(directory, { recursive: true, force: true })
    }
  })
  pty = spawn(
    '/bin/sh',
    [
      '-c',
      `set -e; stty -echo; printf 'READY\\n'; IFS= read -r value; printf 'received:%s\\n' "$value"; stty size`,
    ],
    {
      cols: 40,
      rows: 6,
      encoding: null,
      cwd: directory,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: directory,
        TMPDIR: directory,
        TERM: 'xterm-256color',
        LANG: 'en_US.UTF-8',
      },
    },
  )
  const input = randomUUID()
  let output = Buffer.alloc(0)
  let sent = false
  const exit = await new Promise((resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error('PTY input/resize test timed out')),
      5000,
    )
    pty.onData((data) => {
      try {
        assert.ok(Buffer.isBuffer(data))
        output = Buffer.concat([output, data])
        assert.ok(output.length <= 4096, 'Unexpected unbounded probe output')
        terminal.feed(data)
        if (!sent && output.includes('READY\r\n')) {
          sent = true
          pty.resize(60, 8)
          terminal.resize(60, 8)
          pty.write(input + '\n')
        }
      } catch (error) {
        reject(error)
      }
    })
    pty.onExit((event) => {
      exited = true
      resolve(event)
    })
  })
  assert.equal(exit.exitCode, 0)
  assert.equal(sent, true)
  const snapshot = terminal.snapshot()
  assert.equal(snapshot.cols, 60)
  assert.equal(snapshot.rows, 8)
  // The prefix is produced by the shell after read(), not by terminal input echo.
  assert.equal(snapshot.visibleLines[1].text.trimEnd(), `received:${input}`)
  assert.equal(snapshot.visibleLines[2].text.trim(), '8 60')
  assert.throws(() => process.kill(pty.pid, 0), { code: 'ESRCH' })
})
