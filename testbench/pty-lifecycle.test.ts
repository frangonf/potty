import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type {
  Event,
  OpenOptions,
  Overview,
} from '../packages/session/src/index.ts'
import { FakePty, ptyFixture } from './pty-fixture.ts'

const ignore = () => {}

test('bad guest launch options fail before creating a terminal', async (t) => {
  assert.throws(() => ptyFixture(t, { sessionLimit: 9 }), /session limit/i)
  const { provider, terminals } = ptyFixture(t)
  for (const [options, error] of [
    [{ argv: ['relative'] }, /task arguments/],
    [{ name: ' ' }, /Invalid name/],
    [{ observe: true }, /Select a session/],
    [{ sessionId: 'missing' }, /Unknown session/],
  ] satisfies [OpenOptions, RegExp][])
    await assert.rejects(provider.open(options, ignore), error)
  await assert.rejects(
    Reflect.apply(provider.open, provider, [{}, null]),
    /Missing event listener/,
  )
  assert.equal(terminals.length, 0)
})

test('failed and cancelled launches dispose the terminal and release their slot', async (t) => {
  const first = Promise.withResolvers<FakePty>()
  const second = Promise.withResolvers<FakePty>()
  const attempts = [first, second]
  const argv = ['/bin/fixture', '-n']
  const { provider, terminals } = ptyFixture(t, {
    sessionLimit: 1,
    initialSize: { cols: 50, rows: 18 },
    async spawn(options) {
      assert.deepEqual(options, { cols: 50, rows: 18, argv })
      return attempts.shift()!.promise
    },
  })
  const start = () => provider.open({ argv }, ignore)
  const a = start()
  const disposed = t.mock.method(terminals[0]!, 'dispose')
  assert.equal(terminals[0]!.snapshot().cols, 50)
  // Refusal must not wait on either of the two test-controlled spawns.
  const refused = assert.rejects(start(), /Session limit reached/)
  assert.equal(
    await Promise.race([refused, setImmediate('still pending')]),
    undefined,
  )
  first.reject(Error('spawn failed'))
  await assert.rejects(a, /spawn failed/)
  assert.equal(disposed.mock.callCount(), 1)

  const b = start()
  const cancelled = t.mock.method(terminals[1]!, 'dispose')
  await provider.dispose()
  const late = new FakePty()
  second.resolve(late)
  await assert.rejects(b, /Workspace closed/)
  assert.equal(cancelled.mock.callCount(), 1)
  assert.equal(late.closed, 1)
  assert.deepEqual((await provider.list()).sessions, [])
})

test('guest shell identity, capacity and shutdown follow the running PTYs', async (t) => {
  const shutdown = t.mock.fn(async () => {})
  const { provider, ptys } = ptyFixture(t, { shutdown })
  assert.deepEqual(await provider.list(), {
    project: 'fixture',
    mode: 'guest',
    sessionLimit: 4,
    sessions: [],
    history: [],
  })
  const events: Event[] = []
  const a = await provider.open({}, (e) => events.push(e))
  const ready = events[0]
  assert.ok(ready?.type === 'ready')
  const id = ready.sessionId
  assert.notEqual(a.id, id)
  const name = 'Shell ' + id.slice(0, 5)
  assert.deepEqual(ready, {
    type: 'ready',
    name,
    readOnly: false,
    sessionId: id,
    pid: 123,
    shell: { executable: '/bin/sh' },
  })
  const b = await provider.open({ name: 'Other' }, ignore)
  const info = await provider.list()
  assert.deepEqual(info.sessions[0], {
    id,
    name,
    task: false,
    cols: 80,
    rows: 24,
    attached: true,
    observers: 0,
    pid: 123,
  })
  assert.equal(info.sessions[1]?.name, 'Other')
  assert.equal(await provider.setSessionLimit(1), 1)
  await assert.rejects(provider.setSessionLimit(0), /session limit/i)
  assert.equal((await provider.list()).sessionLimit, 1)
  await assert.rejects(provider.open({}, ignore), /Session limit reached/)
  await provider.closeSessions()
  await setImmediate()
  assert.deepEqual(
    ptys.map((p) => p.closed),
    [1, 1],
  )
  assert.deepEqual(events.at(-1), {
    type: 'error',
    sessionId: id,
    message: 'PTY closed',
  })
  assert.equal(b.send({ type: 'kill' }), false)
  assert.equal(shutdown.mock.callCount(), 0)
  await provider.open({}, ignore)
  await provider.dispose()
  await provider.dispose()
  assert.equal(shutdown.mock.callCount(), 1)
  assert.equal(ptys[2]!.closed, 1)
  await assert.rejects(provider.open({}, ignore), /Workspace closed/)
  assert.equal(ptys.length, 3)
  await assert.rejects(provider.setSessionLimit(4), /Workspace closed/)
})

test('the last 32 completed guest jobs keep times, exit codes and final names in order', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100 })
  const { provider, ptys } = ptyFixture(t)
  const expected: NonNullable<Overview['history']> = []
  const before = await provider.list()
  const program = 'job'.repeat(30)
  const argv = ['/bin/' + program]
  for (let i = 0; i < 33; i++) {
    const started = Date.now()
    const events: Event[] = []
    const channel = await provider.open({ argv }, (e) => events.push(e))
    const [job] = (await provider.list()).sessions
    assert.ok(job?.task)
    assert.equal(job.name, program.slice(0, 64))
    const name = 'step ' + i
    assert.ok(channel.send({ type: 'rename', name }))
    t.mock.timers.tick(17)
    const ended = Date.now()
    const pty = ptys[i]!
    pty.emit('last')
    pty.finish(i)
    await setImmediate()
    const frame = events.at(-2)
    assert.ok(frame?.type === 'snapshot')
    assert.equal(frame.snapshot.visibleLines[0]!.text, 'last')
    assert.deepEqual(events.at(-1), {
      type: 'exit',
      sessionId: job.id,
      exitCode: i,
    })
    assert.equal(channel.send({ type: 'kill' }), false)
    expected.unshift({ name, id: job.id, started, ended, exitCode: i })
    assert.deepEqual((await provider.list()).history, expected.slice(0, 32))
  }
  assert.deepEqual(before.history, [])
  // An ordinary shell and an interrupted job have no task exit to record.
  await provider.open({}, ignore)
  ptys[33]!.finish(11)
  const interrupted = await provider.open({ argv }, ignore)
  assert.ok(interrupted.send({ type: 'kill' }))
  await setImmediate()
  assert.deepEqual((await provider.list()).sessions, [])
  assert.deepEqual((await provider.list()).history, expected.slice(0, 32))
})

test('an invalid scheduled frame closes the task before delivering a corrupt screen', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { provider, ptys, terminals } = ptyFixture(t)
  const events: Event[] = []
  const channel = await provider.open({ argv: ['/bin/check'] }, (e) =>
    events.push(e),
  )
  const ready = events[0]
  assert.ok(ready?.type === 'ready')
  // A valid manager request still has no meaning as terminal input.
  assert.equal(Reflect.apply(channel.send, channel, [{ type: 'list' }]), false)
  const vt = terminals[0]!
  const invalid = { ...vt.snapshot(), cols: 0 }
  t.mock.method(vt, 'snapshot', () => invalid)
  events.length = 0
  ptys[0]!.emit('more')
  await setImmediate()
  t.mock.timers.tick(25)
  await setImmediate()
  assert.deepEqual(events, [
    { type: 'error', sessionId: ready.sessionId, message: 'Invalid snapshot' },
  ])
  assert.equal(ptys[0]!.closed, 1)
  assert.equal(channel.send({ type: 'kill' }), false)
  assert.deepEqual((await provider.list()).sessions, [])
})

test('a guest lost before attach never advertises a usable viewer', async (t) => {
  const events: Event[] = []
  const pty = new FakePty()
  const { provider } = ptyFixture(t, {
    async spawn() {
      pty.end.reject(Error('lost on launch'))
      return pty
    },
  })
  await assert.rejects(
    provider.open({}, (e) => events.push(e)),
    /Session has exited/,
  )
  assert.equal(pty.closed, 1)
  assert.deepEqual(events, [])
  assert.deepEqual((await provider.list()).sessions, [])
})

test('detaching stops rendering while the next viewer still sees pending output', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { provider, ptys, terminals } = ptyFixture(t)
  const controller = await provider.open({}, ignore)
  const render = t.mock.method(terminals[0]!, 'snapshot')
  const pty = ptys[0]!
  pty.emit('first')
  await setImmediate()
  await controller.detach()
  pty.emit(' second')
  await setImmediate()
  t.mock.timers.tick(100)
  assert.equal(render.mock.callCount(), 0)
  const [session] = (await provider.list()).sessions
  const events: Event[] = []
  await provider.open({ sessionId: session!.id }, (e) => events.push(e))
  const frame = events.at(-1)
  assert.ok(frame?.type === 'snapshot')
  assert.equal(frame.snapshot.visibleLines[0]!.text, 'first second')
})

test('a failed exit report closes a task once without recording a success', async (t) => {
  const { provider, ptys, terminals } = ptyFixture(t)
  const events: Event[] = []
  const channel = await provider.open({ argv: ['/bin/check'] }, (e) =>
    events.push(e),
  )
  const disposed = t.mock.method(terminals[0]!, 'dispose')
  const pty = ptys[0]!
  const feed = t.mock.method(terminals[0]!, 'feed')
  const close = t.mock.method(pty, 'close', async () => {
    throw Error('cleanup failed')
  })
  pty.end.reject(Error('guest lost'))
  await setImmediate()
  pty.emit('too late')
  await setImmediate()
  assert.equal(feed.mock.callCount(), 0)
  assert.equal(channel.send({ type: 'kill' }), false)
  assert.equal(close.mock.callCount(), 1)
  const error = events.at(-1)
  assert.ok(error?.type === 'error')
  assert.equal(error.message, 'guest lost')
  assert.equal(disposed.mock.callCount(), 1)
  assert.deepEqual(
    events.map((e) => e.type),
    ['ready', 'snapshot', 'error'],
  )
  assert.deepEqual((await provider.list()).history, [])
})

test('guest IDs keep UUID version and variant bits when randomUUID is unavailable', async (t) => {
  let start = 0
  t.mock.getter(globalThis, 'crypto', () => ({
    getRandomValues(bytes: Uint8Array) {
      for (let i = 0; i < bytes.length; i++) bytes[i] = start + i
      start = 240
      return bytes
    },
  }))
  const { provider } = ptyFixture(t)
  const channel = await provider.open({}, ignore)
  const [session] = (await provider.list()).sessions
  assert.equal(session?.id, '00010203-0405-4607-8809-0a0b0c0d0e0f')
  assert.equal(channel.id, 'f0f1f2f3-f4f5-46f7-b8f9-fafbfcfdfeff')
})
