import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  realpathSync,
  symlinkSync,
  statSync,
  readdirSync,
} from 'node:fs'
import { join } from 'node:path'
import host from '../dist/runtime/packages/sidecar/host.cjs'

function project(t) {
  const base = realpathSync(mkdtempSync('/tmp/pt-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, 'project space'),
    stateRoot = join(base, 'state')
  mkdirSync(root)
  const binding = host.projectBinding(root, { stateRoot })
  return { root, stateRoot, base, binding }
}
test('standalone projects use private canonical state without writing to the working tree', (t) => {
  const { root, base, binding, stateRoot } = project(t)
  symlinkSync(root, join(base, 'alias'))
  const alias = host.projectBinding(join(base, 'alias'), { stateRoot })
  assert.equal(alias.directory, binding.directory)
  assert.equal(alias.root, root)
  assert.notEqual(alias.runId, binding.runId)
  assert.equal(statSync(binding.directory).mode & 0o777, 0o700)
  assert.deepEqual(readdirSync(root), [])
})
test('foreground project hosts share live shells without loading a vault or a user profile', async (t) => {
  const { binding, root, stateRoot } = project(t)
  const first = host.connectProject(binding, { cleanOnly: true })
  t.after(() => first.close())
  let complete
  const ready = new Promise((r) => (complete = r))
  const connection = await first.open(
    (m) => {
      if (
        m.type === 'snapshot' &&
        m.snapshot.visibleLines.some((l) => l.text === 'CLEAN_HERE')
      )
        complete()
    },
    undefined,
    { mode: 'clean' },
  )
  connection.send({ type: 'input', text: "printf '\\nCLEAN_HERE\\n'\r" })
  await Promise.race([
    ready,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('PTY timed out')), 4000).unref(),
    ),
  ])
  await connection.detach()
  const second = host.connectProject(host.projectBinding(root, { stateRoot }), {
    existingOnly: true,
    cleanOnly: true,
  })
  t.after(() => second.close())
  assert.equal(second.pid, first.pid)
  assert.equal(await second.setSessionLimit(1), 1)
  assert.equal((await first.overview()).sessionLimit, 1)
  await assert.rejects(
    first.open(() => {}),
    /Session limit reached/,
  )
  assert.throws(
    () => host.connectProject(binding, { cleanOnly: true, sessionLimit: 2 }),
    /already running/,
  )
  assert.equal((await second.list())[0].id, connection.id)
  await assert.rejects(
    second.open(() => {}, undefined, { mode: 'user' }),
    /clean/i,
  )
  const resumed = await second.open(() => {}, connection.id)
  assert.equal(resumed.pid, connection.pid)
  await resumed.detach()
  assert.deepEqual(readdirSync(root), [])
})
