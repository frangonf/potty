import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import host from '../dist/runtime/packages/sidecar/host.cjs'
import type { Manager } from '../packages/sidecar/src/types.ts'

const pty = createRequire(
  new URL('../packages/sidecar/package.json', import.meta.url),
)('@lydell/node-pty')
const cli = fileURLToPath(
  new URL('../dist/runtime/apps/cli/potty.mjs', import.meta.url),
)

function project(t: TestContext) {
  const cwd = realpathSync(mkdtempSync('/tmp/pt-status-'))
  const env = { HOME: cwd, XDG_STATE_HOME: cwd, PATH: '/usr/bin:/bin' }
  const manager: Manager = host.connectProject(
    host.projectBinding(cwd, { stateRoot: join(cwd, 'potty') }),
    { cleanOnly: true, tasks: true, journal: true },
  )
  t.after(async () => {
    await manager.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  return { manager, cwd, env }
}

test(
  'an attached CLI reports a lost manager as a failure',
  { timeout: 15000 },
  async (t) => {
    const { manager, cwd, env } = project(t)
    const shell = await manager.open(() => {})
    await shell.detach()
    const terminal = pty.spawn(process.execPath, [cli, 'attach', shell.id], {
      cwd,
      env,
      cols: 80,
      rows: 24,
    })
    const ready = Promise.withResolvers<void>()
    const exited = Promise.withResolvers<{ exitCode: number }>()
    let output = ''
    terminal.onData((data: string) => {
      output += data
      if (output.includes('potty$')) ready.resolve()
    })
    terminal.onExit(exited.resolve)
    await Promise.race([ready.promise, exited.promise])
    assert.match(output, /potty\$/)
    await manager.stop()
    assert.equal((await exited.promise).exitCode, 1)
    assert.match(output, /session connection closed/i)
  },
)

test('CLI history distinguishes signal termination from exit zero', async (t) => {
  const { manager, cwd, env } = project(t)
  for (const [name, command] of [
    ['normal', 'exit 0'],
    ['killed', 'kill -TERM $$'],
  ] as const) {
    const task = await manager.open(
      () => {},
      undefined,
      { mode: 'clean' },
      {
        name,
        argv: ['/bin/sh', '-c', command],
      },
    )
    await task.closed
  }
  const history = execFileSync(process.execPath, [cli, 'history'], {
    cwd,
    env,
    encoding: 'utf8',
  })
  assert.match(history, /normal  exit 0/)
  assert.match(history, /killed  signal 15/)
})
