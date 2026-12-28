import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import host from '../dist/runtime/packages/sidecar/host.cjs'

function project(t: TestContext) {
  const base = realpathSync(mkdtempSync('/tmp/pt-'))
  const root = join(base, 'project')
  mkdirSync(root)
  t.after(() => rmSync(base, { recursive: true, force: true }))
  return { base, root }
}

test('stop rejects an explicit empty project before selecting a manager', (t) => {
  const { base, root } = project(t)
  const bin = fileURLToPath(
    new URL('../dist/runtime/apps/cli/potty.mjs', import.meta.url),
  )
  const stop = (...args: string[]) =>
    spawnSync(process.execPath, [bin, '--clean', 'stop', '--yes', ...args], {
      cwd: root,
      env: {
        HOME: base,
        XDG_STATE_HOME: join(base, 'state'),
        PATH: '/usr/bin:/bin',
      },
      encoding: 'utf8',
      timeout: 8000,
    })
  for (const flags of [['--project', ''], ['-p', ''], ['--project=']]) {
    const result = stop(...flags)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /non-empty project/i)
  }
  assert.match(stop().stderr, /No running manager/)
})

test('a whitespace folder cannot invalidate the session list', async (t) => {
  const { base, root } = project(t)
  const manager = host.connectProject(
    host.projectBinding(root, { stateRoot: join(base, 'state') }),
    { cleanOnly: true },
  )
  try {
    for (const folder of ['   ', ' '.repeat(64) + 'docs']) {
      mkdirSync(join(root, folder))
      const session = await manager.open(
        () => {},
        undefined,
        { mode: 'clean' },
        { folder },
      )
      await session.detach()
      const list = await manager.list()
      assert.equal(list.at(-1)?.name, 'Shell ' + session.id.slice(0, 5))
    }
  } finally {
    await manager.close()
  }
})
