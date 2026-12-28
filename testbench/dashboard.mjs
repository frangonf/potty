import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const pty = createRequire(
  new URL('../packages/sidecar/package.json', import.meta.url),
)('@lydell/node-pty')
const bin = resolve(process.argv[2])
const cwd = mkdtempSync('/tmp/pt-tui-')
const env = {
  HOME: cwd,
  XDG_STATE_HOME: join(cwd, 'state'),
  TMPDIR: cwd,
  TERM: 'xterm-256color',
  LANG: 'C.UTF-8',
  PATH: dirname(process.execPath) + ':/usr/bin:/bin',
  POTTY_CLI: resolve('dist/runtime/apps/cli/potty.mjs'),
}
const server = spawn(env.POTTY_CLI, ['serve', '--clean'], {
  cwd,
  env,
  stdio: ['ignore', 'pipe', 'inherit'],
})
const done = once(server, 'close')
function cli(...args) {
  const result = spawnSync(env.POTTY_CLI, args, {
    env,
    cwd,
    timeout: 10000,
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}

async function dashboard(args, id, label) {
  const app = pty.spawn(bin, args, { cwd, env, cols: 100, rows: 18 })
  let text = '',
    quitting = false
  await new Promise((ok, fail) => {
    const timer = setTimeout(() => {
      app.kill()
      fail(Error('Dashboard did not show session ' + id + '\n' + text))
    }, 15000)
    app.onData((chunk) => {
      text += chunk
      if (!quitting && text.includes(id)) {
        quitting = true
        app.write('q')
      }
    })
    app.onExit(({ exitCode }) => {
      clearTimeout(timer)
      exitCode ? fail(Error('Dashboard exit ' + exitCode)) : ok()
    })
  })
  assert.ok(text.includes(label))
  assert.match(text, /exit 0/)
  assert.ok(text.includes('\x1b[?1049l'))
}

try {
  const [message] = await Promise.race([
    once(server.stdout, 'data'),
    done,
    delay(12000, [], { ref: false }),
  ])
  assert.match(String(message), /Serving/)
  const receipt = randomUUID()
  const id = cli(
    'run',
    '--clean',
    '--id',
    receipt,
    '--name',
    'dispatch',
    '--',
    '/bin/echo',
    'ok',
  )
  cli('wait', id)
  await dashboard([], id, 'dispatch')
  cli('stop', '--yes')
  assert.equal((await done)[0], 0)
  await dashboard([receipt], id, receipt)
  console.log('Verified project jobs and an offline receipt in a native PTY')
} finally {
  server.kill()
  await done
  rmSync(cwd, { recursive: true, force: true })
}
