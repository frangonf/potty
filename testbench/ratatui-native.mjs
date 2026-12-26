import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const pty = createRequire(
  new URL('../packages/sidecar/package.json', import.meta.url),
)('@lydell/node-pty')
const dir = mkdtempSync(join(tmpdir(), 'dispatch-'))
try {
  const child = pty.spawn(resolve(process.argv[2]), [], {
    cwd: dir,
    cols: 70,
    rows: 18,
    env: {
      TERM: 'xterm-256color',
      HOME: dir,
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
    },
  })
  let screen = '',
    sent = false,
    quitting = false
  await new Promise((ok, fail) => {
    const timer = setTimeout(() => {
      child.kill()
      fail(Error('No terminal interaction'))
    }, 10000)
    child.onData((chunk) => {
      screen += chunk
      if (!sent && screen.includes('Selected')) {
        sent = true
        child.write('\x1b[B')
      }
      if (sent && !quitting && screen.includes('Failed')) {
        quitting = true
        child.write('q')
      }
    })
    child.onExit(({ exitCode }) => {
      clearTimeout(timer)
      exitCode ? fail(Error('Exit ' + exitCode)) : ok()
    })
  })
  assert.match(screen, /Failed/)
  console.log('Native PTY selected the failed job and exited cleanly')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
