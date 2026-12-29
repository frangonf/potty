import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import runtime from '../dist/runtime/packages/sidecar/host.cjs'
import wire from '../dist/runtime/packages/protocol/wire.cjs'
import type { Manager } from '../packages/sidecar/src/types.ts'

const host = runtime as typeof import('../packages/sidecar/src/host.ts').default

function project(t: TestContext) {
  const base = realpathSync(mkdtempSync('/tmp/pt-'))
  const root = join(base, 'project')
  mkdirSync(root)
  const binding = host.projectBinding(root, { stateRoot: join(base, 'state') })
  const ipc = join(binding.directory, 'ipc')
  const descriptor = join(ipc, 'manager.json')
  const handles: Manager[] = []
  t.after(async () => {
    for (const handle of handles.reverse()) await handle.close()
    rmSync(base, { recursive: true, force: true })
  })
  function connect(existingOnly = false, runId?: string) {
    const manager = host.connectProject(binding, {
      cleanOnly: true,
      existingOnly,
      runId,
    })
    assert.ok(manager)
    handles.push(manager)
    return manager
  }
  return { binding, connect, ipc, descriptor }
}

test('a stale client cannot stop a replacement launched from the same binding', async (t) => {
  const { connect, descriptor } = project(t)
  const first = connect()
  await first.list()
  const old = connect(true)
  const runId = () => JSON.parse(readFileSync(descriptor, 'utf8')).runId
  const previous = runId()
  await first.close()
  assert.equal(old.ended, true)
  const replacement = connect()
  await replacement.list()
  await assert.rejects(old.stop(), /sidecar changed/i)
  assert.equal(old.ended, true)
  assert.notEqual(runId(), previous)
  const fresh = connect(true)
  assert.equal(fresh.pid, replacement.pid)
  assert.equal(fresh.runId, replacement.runId)
  assert.deepEqual(await fresh.list(), [])
})

test('connectProject pins manager launch identity and refuses replacements or launches', async (t) => {
  const { binding, connect, descriptor } = project(t)
  const first = connect()
  await first.list()
  const expected = JSON.parse(readFileSync(descriptor, 'utf8')).runId
  assert.equal(first.runId, expected)

  const pinned = connect(true, expected)
  assert.equal(pinned.pid, first.pid)
  assert.equal(pinned.runId, expected)
  assert.deepEqual(await pinned.list(), [])

  await first.close()
  assert.equal(
    host.connectProject(binding, {
      cleanOnly: true,
      existingOnly: true,
      runId: expected,
    }),
    null,
  )
  assert.throws(
    () =>
      host.connectProject(binding, {
        cleanOnly: true,
        runId: expected,
      }),
    /existing manager/i,
  )
  for (const invalid of ['', 'bad\nid', 'x'.repeat(129)]) {
    assert.throws(
      () =>
        host.connectProject(binding, {
          cleanOnly: true,
          existingOnly: true,
          runId: invalid,
        }),
      /Invalid manager launch identity/,
    )
  }

  const replacement = connect()
  await replacement.list()
  assert.notEqual(replacement.runId, expected)
  assert.throws(
    () =>
      host.connectProject(binding, {
        cleanOnly: true,
        existingOnly: true,
        runId: expected,
      }),
    /sidecar changed/i,
  )
  assert.deepEqual(await replacement.list(), [])
})

test('a missing resume target never creates a shell', async (t) => {
  const { connect } = project(t)
  const manager = connect()
  await assert.rejects(
    manager.open(() => {}, ''),
    /Invalid session ID/,
  )
  await assert.rejects(
    manager.open(() => {}, undefined, undefined, { observe: true }),
    /Invalid session ID/,
  )
  assert.deepEqual(await manager.list(), [])
})

test(
  'a new client resumes the same shell after its controller loses the connection',
  { timeout: 15000 },
  async (t) => {
    const { connect } = project(t)
    const manager = connect()
    const marked = Promise.withResolvers<void>()
    const original = await manager.open((event) => {
      if (
        event.type === 'snapshot' &&
        event.snapshot.visibleLines.some((line) => line.text === 'TEST_BEFORE')
      )
        marked.resolve()
    })
    original.send({
      type: 'input',
      text: "mark=kept; printf '\\nTEST_%s\\n' BEFORE\r",
    })
    await marked.promise
    // Local validation closes this socket without a detach request.
    assert.equal(original.send({ type: 'resize', cols: 0, rows: 24 }), false)
    await original.closed
    const next = connect(true)
    for (let i = 0; i < 100 && (await next.list())[0]?.attached; i++)
      await delay(10)
    const resumed = Promise.withResolvers<void>()
    const restored = Promise.withResolvers<void>()
    const session = await next.open((event) => {
      if (event.type !== 'snapshot') return
      for (const line of event.snapshot.visibleLines) {
        if (line.text === 'TEST_BEFORE') restored.resolve()
        if (line.text === 'TEST_kept') resumed.resolve()
      }
    }, original.id)
    assert.equal(session.id, original.id)
    assert.equal(session.pid, original.pid)
    await restored.promise
    session.send({ type: 'input', text: 'printf \'\\nTEST_%s\\n\' "$mark"\r' })
    await resumed.promise
    await session.detach()
  },
)

test('stale, incompatible and malformed descriptors survive discovery unchanged', (t) => {
  const { connect, ipc, descriptor } = project(t)
  mkdirSync(ipc, { mode: 0o700 })
  const info = {
    version: wire.VERSION,
    runId: crypto.randomUUID(),
    pid: 1,
    persistent: false,
  }
  for (const [source, reason] of [
    [JSON.stringify(info), /Stale sidecar/],
    [
      JSON.stringify({ ...info, version: wire.VERSION - 1 }),
      /Incompatible sidecar/,
    ],
    ['{"incomplete":', /Invalid sidecar descriptor/],
    [
      JSON.stringify({ ...info, cleanOnly: 'false' }),
      /Invalid sidecar descriptor/,
    ],
  ] as const) {
    writeFileSync(descriptor, source, { mode: 0o600 })
    assert.throws(() => connect(), reason)
    assert.equal(readFileSync(descriptor, 'utf8'), source)
  }
})
