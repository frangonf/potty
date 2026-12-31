import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type { Action, Event } from '../packages/session/src/index.ts'
import { ptyFixture } from './pty-fixture.ts'

function frame(events: Event[]) {
  const last = events.at(-1)
  assert.ok(last?.type === 'snapshot')
  return last
}

async function connected(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const { provider, ptys } = ptyFixture(t)
  const events: Event[] = []
  const owner = await provider.open({}, (m) => events.push(m))
  const { sessionId } = frame(events)
  const ready = events[0]
  assert.ok(ready?.type === 'ready' && !ready.readOnly)
  assert.equal(ready.sessionId, sessionId)
  return { provider, pty: ptys[0]!, owner, events, sessionId }
}

test('keys, focus, paste and terminal replies respect the active PTY modes', async (t) => {
  const {
    owner: { send },
    pty,
    events,
    sessionId,
  } = await connected(t)
  const key = (code: string, mods = 0) =>
    send({ type: 'key', action: 'press', code, mods })
  key('ArrowUp')
  key('KeyC', 2)
  key('Enter')
  key('Tab', 1)
  for (const action of ['press', 'repeat', 'release'] as const)
    send({ type: 'key', code: 'KeyA', action, mods: 0, text: 'y' })
  send({ type: 'focus', focused: true })
  const paste = { type: 'paste' as const, text: 'one\ntwo' }
  assert.ok(send(paste))
  pty.emit('\x1b[?1h\x1b[?1004h\x1b[?2004h\x1b[2;3H\x1b[6n')
  await setImmediate()
  key('ArrowUp')
  assert.ok(send({ type: 'input', text: paste.text }))
  assert.ok(send(paste))
  send({ type: 'focus', focused: true })
  send({ type: 'focus', focused: false })
  assert.deepEqual(
    events.filter((m) => m.type === 'notice'),
    [{ type: 'notice', sessionId, message: 'Paste refused' }],
  )
  assert.deepEqual(pty.writes, [
    '\x1b[A',
    '\x03',
    '\r',
    '\x1b[Z',
    'y',
    'y',
    '\x1b[2;3R',
    '\x1bOA',
    'one\ntwo',
    '\x1b[200~one\ntwo\x1b[201~',
    '\x1b[I',
    '\x1b[O',
  ])
})

test('one-axis resizes update both the screen and mouse bounds without redundant PTY resizes', async (t) => {
  const { owner, pty, events } = await connected(t)
  const resize = (cols: number, rows: number) =>
    owner.send({ type: 'resize', cols, rows })
  const click = (x: number, y: number) =>
    owner.send({
      type: 'mouse',
      action: 'press',
      button: 'left',
      x,
      y,
      mods: 0,
    })
  click(0, 0)
  pty.emit('\x1b[?1002h\x1b[?1006h')
  await setImmediate()
  assert.throws(() => resize(241, 24), /Invalid dimensions/)
  assert.ok(resize(80, 24))
  assert.ok(resize(82, 24))
  assert.ok(resize(82, 22))
  assert.ok(resize(82, 22))
  click(0, 0)
  click(81, 21)
  click(82, 21)
  click(81, 22)
  assert.deepEqual(pty.writes, ['\x1b[<0;1;1M', '\x1b[<0;82;22M'])
  assert.deepEqual(pty.resizes, [
    [82, 24],
    [82, 22],
  ])
  t.mock.timers.tick(25)
  const { cols, rows } = frame(events).snapshot
  assert.deepEqual([cols, rows], [82, 22])
})

test('a Shift-drag release does not replace the selected screen with an unchanged frame', async (t) => {
  const { owner, pty, events } = await connected(t)
  const count = events.length
  for (const action of ['press', 'release'] as const) {
    owner.send({
      type: 'key',
      code: 'ShiftLeft',
      mods: action === 'press' ? 1 : 0,
      action,
    })
    t.mock.timers.tick(25)
  }
  assert.deepEqual(pty.writes, [])
  assert.equal(events.length, count)
})

test('output coalesces for 25 ms and scrollback follows typing without reacting to key releases or focus', async (t) => {
  const { provider, owner, sessionId, events, pty } = await connected(t)
  const seen: Event[] = []
  // Attaching sends the pending screen immediately. No duplicate is due.
  owner.send({ type: 'focus', focused: true })
  await provider.open({ sessionId, observe: true }, (m) => seen.push(m))
  const ready = seen[0]
  assert.ok(ready?.type === 'ready' && ready.readOnly)
  assert.equal(ready.sessionId, sessionId)
  const sequence = frame(seen).sequence
  events.length = seen.length = 0
  t.mock.timers.tick(25)
  assert.deepEqual([events, seen], [[], []])
  pty.emit('first\r\n' + 'body\r\n'.repeat(23))
  await setImmediate()
  t.mock.timers.tick(13)
  pty.emit('la')
  pty.emit('st')
  await setImmediate()
  t.mock.timers.tick(11)
  assert.deepEqual([events, seen], [[], []])
  t.mock.timers.tick(1)
  assert.equal(events.length, 1)
  assert.equal(frame(events).sequence, sequence + 1)
  const bottom = () => frame(events).snapshot.visibleLines.at(-1)?.text
  assert.equal(bottom(), 'last')
  const key = { type: 'key', code: 'KeyX', mods: 0, text: 'x' } as const
  for (const action of [
    { ...key, action: 'press' },
    { type: 'input', text: 'typed' },
    { type: 'paste', text: 'pasted' },
  ] satisfies Action[]) {
    owner.send({ type: 'scroll', delta: -1 })
    owner.send({ ...key, action: 'release' })
    // Holding Shift to select scrollback must not jump to the bottom.
    owner.send({ type: 'key', code: 'ShiftLeft', action: 'press', mods: 1 })
    owner.send({ type: 'key', code: 'ShiftLeft', action: 'release', mods: 0 })
    owner.send({ type: 'focus', focused: false })
    t.mock.timers.tick(25)
    assert.equal(frame(events).snapshot.visibleLines[0]!.text, 'first')
    assert.ok(owner.send(action))
    t.mock.timers.tick(25)
    assert.equal(bottom(), 'last')
  }
  assert.deepEqual(pty.writes, ['x', 'typed', 'pasted'])
  assert.equal(events.length, 7)
  assert.deepEqual(seen, events)
})

test('eight viewers share one controller and failed listeners never claim a slot', async (t) => {
  const { provider, owner, sessionId, pty } = await connected(t)
  const target = { sessionId }
  const watch = { ...target, observe: true }
  const ignore = () => {}
  await assert.rejects(provider.open(target, ignore), /already controlled/)
  await assert.rejects(
    provider.open({ observe: true }, ignore),
    /Select a session/,
  )
  await assert.rejects(
    provider.open(watch, (event) => {
      if (event.type === 'snapshot') throw Error('cannot draw')
    }),
    /cannot draw/,
  )
  await assert.rejects(provider.open(target, ignore), /already controlled/)
  const observers = await Promise.all(
    Array.from({ length: 7 }, () => provider.open(watch, ignore)),
  )
  await assert.rejects(provider.open(watch, ignore), /Too many viewers/)
  for (const view of observers) assert.equal(view.send({ type: 'kill' }), false)
  await owner.detach()
  await assert.rejects(
    provider.open(target, () => {
      throw Error('cannot attach')
    }),
    /cannot attach/,
  )
  const next = await provider.open(target, ignore)
  await owner.detach()
  await observers[0]!.detach()
  const input = { type: 'input', text: 'owner' } as const
  assert.equal(owner.send(input), false)
  assert.equal(observers[0]!.send(input), false)
  assert.ok(next.send(input))
  assert.deepEqual(pty.writes, ['owner'])
  const info = (await provider.list()).sessions[0]!
  assert.ok(info.attached)
  assert.equal(info.observers, 6)
})

test('the 65536-byte PTY budget survives handoff and frees only completed UTF-8 bytes', async (t) => {
  const { provider, owner, pty, sessionId } = await connected(t)
  const first = Promise.withResolvers<void>()
  const rest = Promise.withResolvers<void>()
  pty.gate = first.promise
  assert.ok(owner.send({ type: 'input', text: 'é' }))
  pty.gate = rest.promise
  for (const n of [8192, 8192, 8192, 8191])
    assert.ok(owner.send({ type: 'input', text: 'é'.repeat(n) }))
  await owner.detach()
  const { send } = await provider.open({ sessionId }, () => {})
  const enter = {
    type: 'key',
    code: 'Enter',
    action: 'press',
    mods: 0,
  } as const
  assert.throws(() => send(enter), /Input queue full/)
  first.resolve()
  await setImmediate()
  assert.ok(send(enter))
  assert.throws(() => send({ type: 'input', text: 'é' }), /Input queue full/)
  assert.ok(send(enter))
  assert.throws(() => send(enter), /Input queue full/)
  rest.resolve()
  await setImmediate()
  assert.ok(send({ type: 'input', text: 'ok' }))
  assert.deepEqual(
    pty.writes.map((s) => Buffer.byteLength(s)),
    [2, 16384, 16384, 16384, 16382, 1, 1, 2],
  )
})

test('multiple rejected writes end the session once for both controller and observer', async (t) => {
  const { provider, owner, pty, sessionId, events } = await connected(t)
  const seen: Event[] = []
  await provider.open({ sessionId, observe: true }, (m) => seen.push(m))
  events.length = seen.length = 0
  const gate = Promise.withResolvers<void>()
  pty.gate = gate.promise
  const input = { type: 'input', text: 'a' } as const
  assert.ok(owner.send(input))
  assert.ok(owner.send(input))
  gate.reject(Error('write failed'))
  await setImmediate()
  assert.deepEqual(events, [
    { type: 'error', sessionId, message: 'write failed' },
  ])
  assert.deepEqual(seen, events)
  assert.equal(pty.closed, 1)
  assert.equal(owner.send(input), false)
  const now = Date.now()
  t.mock.timers.runAll()
  assert.equal(Date.now(), now, 'no scheduled refresh after a failed write')
})
