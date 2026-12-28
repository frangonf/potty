import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  mkdtempSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
  symlinkSync,
} from 'node:fs'
import { createConnection } from 'node:net'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import wire from '../dist/runtime/packages/protocol/wire.cjs'
import host from '../dist/runtime/packages/sidecar/host.cjs'
import {
  reserveJob,
  finishJob,
  readReceipt,
} from '../dist/runtime/packages/sidecar/receipts.mjs'

const cli = fileURLToPath(
  new URL('../dist/runtime/apps/cli/potty.mjs', import.meta.url),
)
const spawn = { type: 'spawn', cols: 80, rows: 24, profile: { mode: 'clean' } }

function project(t) {
  const base = realpathSync(mkdtempSync('/tmp/pt-jobs-'))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const root = join(base, 'project')
  mkdirSync(root)
  const env = { HOME: base, XDG_STATE_HOME: base, PATH: '/usr/bin:/bin' }
  const binding = host.projectBinding(root, { stateRoot: join(base, 'potty') })
  const call = (...args) =>
    spawnSync(process.execPath, [cli, '--clean', ...args], {
      env,
      cwd: root,
      timeout: 8000,
      encoding: 'utf8',
    })
  const status = (id) => {
    const result = call('status', id)
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  return {
    binding,
    root,
    call,
    status,
    db: join(binding.directory, 'jobs.sqlite'),
  }
}

test(
  'a lost submission reply leaves one attempt recoverable from a second client',
  { timeout: 30000 },
  async (t) => {
    const { binding, root, call, status, db } = project(t)
    assert.notEqual(call('status', randomUUID()).status, 0)
    assert.notEqual(call('new', '--id', randomUUID()).status, 0)
    assert.notEqual(call('run', '--id', 'invalid', '--', 'true').status, 0)
    assert.equal(existsSync(db), false)
    const manager = host.connectProject(binding, {
      cleanOnly: true,
      tasks: true,
    })
    t.after(() => manager.close())
    await manager.list()
    const ipc = join(binding.directory, 'ipc')
    const { runId } = JSON.parse(
      readFileSync(join(ipc, 'manager.json'), 'utf8'),
    )
    const id = randomUUID()
    const argv = [
      '/bin/sh',
      '-c',
      'echo synthetic >> counter; while [ ! -f done ]; do sleep 0.05; done; exit 7',
    ]
    const socket = createConnection(join(ipc, 'sidecar.sock'))
    await once(socket, 'connect')
    // Drop the reply before even learning the session ID.
    socket.end(
      [
        { type: 'hello', version: wire.VERSION, vault: root, runId },
        { ...spawn, argv, receiptId: id },
      ]
        .map((m) => JSON.stringify(m) + '\n')
        .join(''),
    )
    socket.resume()
    await once(socket, 'close')
    for (let i = 0; i < 200 && !existsSync(join(root, 'counter')); i++)
      await delay(20)
    const live = status(id)
    assert.equal(live.state, 'running')
    assert.equal(live.id, id)
    const duplicate = call('run', '--id', id, '--', ...argv)
    assert.notEqual(duplicate.status, 0)
    assert.match(duplicate.stderr, /already reserved/i)
    writeFileSync(join(root, 'done'), '')
    assert.equal(call('wait', live.sessionId).status, 7)
    const expected = { ...live, state: 'exited', exitCode: 7 }
    assert.deepEqual(status(id), expected)
    const another = call('run', '--id', 'auto', '--', 'true')
    assert.equal(another.status, 0, another.stderr)
    const generated = another.stderr.match(/[0-9a-f-]{36}/)[0]
    assert.equal(call('wait', another.stdout.trim()).status, 0)
    assert.deepEqual(status(generated), {
      id: generated,
      sessionId: another.stdout.trim(),
      state: 'exited',
      exitCode: 0,
    })
    assert.doesNotMatch(readFileSync(db, 'latin1'), /counter|synthetic/)
    await manager.close()
    assert.deepEqual(status(id), expected)
    const second = host.connectProject(binding, {
      cleanOnly: true,
      tasks: true,
    })
    t.after(() => second.close())
    await assert.rejects(
      second.open(() => {}, undefined, spawn.profile, { argv, receiptId: id }),
      /already reserved/i,
    )
    assert.equal(readFileSync(join(root, 'counter'), 'utf8'), 'synthetic\n')
  },
)

test('unfinished reservations are unknown, signaled jobs stay distinct, and unsafe ledgers fail closed', async (t) => {
  const { binding, db, status, call, root } = project(t)
  const id = randomUUID(),
    sessionId = randomUUID()
  reserveJob(binding.directory, id, sessionId)
  assert.deepEqual(status(id), { id, sessionId, state: 'unknown' })
  assert.throws(
    () => reserveJob(binding.directory, id, randomUUID()),
    /already reserved/i,
  )
  finishJob(binding.directory, id, sessionId, { exitCode: 0, signal: 15 })
  assert.deepEqual(status(id), { id, sessionId, state: 'signaled', signal: 15 })
  assert.throws(() =>
    finishJob(binding.directory, id, sessionId, { exitCode: 0 }),
  )
  writeFileSync(db, '')
  assert.throws(() => reserveJob(binding.directory, id, sessionId))
  const other = join(root, 'other')
  writeFileSync(other, '')
  rmSync(db)
  symlinkSync(other, db)
  assert.throws(() => reserveJob(binding.directory, id, sessionId))
  assert.notEqual(call('status', id).status, 0)
  assert.equal(readFileSync(other, 'utf8'), '')
})

test('a crash while creating the ledger leaves the project ready for a new reservation', (t) => {
  const { binding, db, call, status } = project(t)
  const id = randomUUID(),
    sessionId = randomUUID()
  const receipts = new URL(
    '../dist/runtime/packages/sidecar/receipts.mjs',
    import.meta.url,
  )
  const crashed = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `import { DatabaseSync } from 'node:sqlite'
      import { reserveJob } from ${JSON.stringify(receipts.href)}
      DatabaseSync.prototype.exec = () => process.kill(process.pid, 'SIGKILL')
      reserveJob(...${JSON.stringify([binding.directory, id, sessionId])})`,
    ],
    { timeout: 8000, encoding: 'utf8' },
  )
  assert.equal(crashed.signal, 'SIGKILL', crashed.stderr)
  assert.match(call('status', id).stderr, /No recorded job receipts/)
  reserveJob(binding.directory, id, sessionId)
  assert.deepEqual(status(id), { id, sessionId, state: 'unknown' })
  assert.deepEqual(
    readdirSync(binding.directory).filter((name) => name.startsWith('jobs')),
    [basename(db)],
  )
})

test('full project ledgers reject new reservations without evicting older jobs', (t) => {
  const { binding, db } = project(t)
  const id = randomUUID(),
    sessionId = randomUUID()
  reserveJob(binding.directory, id, sessionId)
  const sqlite = new DatabaseSync(db)
  try {
    sqlite.exec('BEGIN')
    const add = sqlite.prepare('INSERT INTO jobs(id,sessionId) VALUES(?,?)')
    for (let i = 1; i < 4096; i++) add.run(randomUUID(), randomUUID())
    sqlite.exec('COMMIT')
  } finally {
    sqlite.close()
  }
  assert.throws(
    () => reserveJob(binding.directory, randomUUID(), randomUUID()),
    /limit/,
  )
  finishJob(binding.directory, id, sessionId, { exitCode: 7 })
  assert.equal(readReceipt(binding.directory, id).exitCode, 7)
})
