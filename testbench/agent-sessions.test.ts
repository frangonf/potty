import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import host from '../dist/runtime/packages/sidecar/host.cjs'
import { serveWeb } from '../dist/runtime/apps/web/server.mjs'
import type { Manager } from '../packages/sidecar/src/types.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as runtime from '../dist/runtime/packages/session/index.mjs'
import type {
  Action,
  AgentSessionOptions,
  Event,
  Listener,
  Provider,
} from '../packages/session/src/index.ts'

const { agentSession, sessions } =
  runtime as typeof import('../packages/session/src/index.ts')

function fixture(readOnly = false) {
  const sessionId = crypto.randomUUID()
  const sent: Action[] = []
  const events: Event[] = []
  let receive: Listener
  let opened = 0,
    detached = 0
  const provider: Provider = {
    async list() {
      return { mode: 'test', project: 'demo', sessions: [] }
    },
    async open(options, listener) {
      opened++
      assert.deepEqual(options, { sessionId })
      receive = listener
      listener({ type: 'ready', sessionId, readOnly, pid: 1, name: 'demo' })
      return {
        id: crypto.randomUUID(),
        send(event) {
          sent.push(event)
          return true
        },
        async detach() {
          detached++
        },
      }
    },
  }
  const workspace = sessions(provider)
  const options = { sessionId, receive: (event: Event) => events.push(event) }
  return {
    sessionId,
    workspace,
    options,
    sent,
    events,
    emit: (event: Event) => receive(event),
    counts: () => [opened, detached],
    open: (approve: AgentSessionOptions['approve']) =>
      agentSession(workspace, { ...options, approve }),
  }
}

test('agent sessions require a specific writable attachment and an approver', async () => {
  const f = fixture(true)
  await assert.rejects(
    agentSession(f.workspace, {
      ...f.options,
      // @ts-expect-error JavaScript callers must not start a shell by omitting the target.
      sessionId: undefined,
      approve: () => true,
    }),
  )
  // @ts-expect-error No default approval policy.
  await assert.rejects(agentSession(f.workspace, f.options))
  assert.deepEqual(f.counts(), [0, 0])
  await assert.rejects(
    f.open(() => true),
    /control/i,
  )
  assert.deepEqual(f.counts(), [1, 1])
})

test('one controller routes human input or explicitly approved agent input', async () => {
  const f = fixture()
  const requests: unknown[] = []
  const session = await f.open((request) => {
    assert.ok(Object.isFrozen(request))
    requests.push(request)
    return request.text !== 'deny'
  })
  assert.equal(session.control, 'human')
  assert.equal(session.sessionId, f.sessionId)
  assert.equal(session.send({ type: 'resize', cols: 80, rows: 24 }), true)
  const agent = session.grant()
  assert.equal(session.control, 'agent')
  assert.throws(() => session.grant())
  assert.equal(session.send({ type: 'kill' }), false)
  assert.equal(await agent.command('deny'), false)
  assert.equal(await agent.text('é'), true)
  assert.equal(await agent.command('pwd'), true)
  assert.deepEqual(requests, [
    { sessionId: f.sessionId, type: 'command', text: 'deny' },
    { sessionId: f.sessionId, type: 'text', text: 'é' },
    { sessionId: f.sessionId, type: 'command', text: 'pwd' },
  ])
  assert.deepEqual(f.sent, [
    { type: 'resize', cols: 80, rows: 24 },
    { type: 'input', text: 'é' },
    { type: 'input', text: 'pwd\r' },
  ])
  await session.detach()
  assert.deepEqual(f.counts(), [1, 1])
})

test('takeover cancels a pending approval and handback cannot revive old input', async () => {
  const f = fixture()
  const first = Promise.withResolvers<boolean>()
  const second = Promise.withResolvers<boolean>()
  const signals: AbortSignal[] = []
  const session = await f.open((_, signal) => {
    signals.push(signal)
    return signals.length === 1 ? first.promise : second.promise
  })
  const stale = session.grant()
  const pending = stale.command('old')
  assert.equal(await stale.text('queued'), false)
  session.takeOver()
  assert.ok(signals[0]?.aborted)
  assert.equal(await pending, false)
  assert.ok(session.send({ type: 'input', text: 'human' }))
  const fresh = session.grant()
  assert.equal(await stale.text('late'), false)
  const next = fresh.command('new')
  first.resolve(true)
  await Promise.resolve()
  assert.equal(await fresh.text('queued'), false)
  second.resolve(true)
  assert.ok(await next)
  assert.equal(signals.length, 2)
  assert.deepEqual(f.sent, [
    { type: 'input', text: 'human' },
    { type: 'input', text: 'new\r' },
  ])
  await session.detach()
})

test('only bounded single-line text reaches approval, and errors fail closed', async () => {
  const f = fixture()
  let calls = 0
  const session = await f.open(async () => {
    if (++calls === 1) throw Error('cancelled')
    return true
  })
  const agent = session.grant()
  for (const text of [
    '',
    '\0',
    '\n',
    '\r',
    '\t',
    '\x1b[A',
    '\x7f',
    '\x9b',
    '\u2028',
    '\u202e',
    '\ud800',
    'é'.repeat(2049),
  ]) {
    await assert.rejects(agent.command(text))
    await assert.rejects(agent.text(text))
  }
  assert.equal(calls, 0)
  await assert.rejects(agent.text('hello'), /cancelled/)
  assert.deepEqual(f.sent, [])
  assert.ok(await agent.text('é'.repeat(2048)))
  await session.detach()
})

for (const end of ['exit', 'error', 'detach'] as const) {
  test(
    end + ' revokes agent and human input before further callbacks',
    async () => {
      const f = fixture()
      const decision = Promise.withResolvers<boolean>()
      const session = await f.open(() => decision.promise)
      const agent = session.grant()
      const pending = agent.command('late')
      decision.resolve(true)
      if (end === 'detach') await session.detach()
      else {
        f.emit(
          end === 'exit'
            ? { type: 'exit', exitCode: 9 }
            : { type: 'error', message: 'lost' },
        )
        assert.equal(f.events.at(-1)?.type, end)
      }
      assert.equal(await pending, false)
      session.takeOver()
      assert.equal(session.control, 'closed')
      assert.throws(() => session.grant())
      assert.equal(await agent.text('late'), false)
      assert.equal(session.send({ type: 'kill' }), false)
      await session.detach()
      assert.deepEqual(f.counts(), [1, end === 'detach' ? 1 : 0])
      assert.deepEqual(f.sent, [])
    },
  )
}

test('a resolved approval cannot cross a same-turn takeover and handback', async () => {
  const f = fixture()
  const next = Promise.withResolvers<boolean>()
  const session = await f.open(({ text }) => text === 'old' || next.promise)
  const old = session.grant().command('old')
  session.takeOver()
  const fresh = session.grant()
  const accepted = fresh.command('fresh')
  assert.equal(await old, false)
  assert.equal(await fresh.text('overlap'), false)
  next.resolve(true)
  assert.equal(await accepted, true)
  assert.deepEqual(f.sent, [{ type: 'input', text: 'fresh\r' }])
  await session.detach()
})

test(
  'approved commands and human takeover share one real foreground PTY',
  { timeout: 20000 },
  async (t) => {
    const base = realpathSync(mkdtempSync('/tmp/pa-'))
    const project = join(base, 'project')
    mkdirSync(project)
    const manager: Manager = host.connectProject(
      host.projectBinding(project, { stateRoot: join(base, 'state') }),
      { cleanOnly: true },
    )
    t.after(async () => {
      await manager.close()
      rmSync(base, { recursive: true, force: true })
    })
    const gateway = await serveWeb(manager, {
      root: project,
      profile: { mode: 'clean' },
      appOrigin: undefined,
    })
    t.after(() => gateway.close())
    const { origin, hash } = new URL(gateway.url)
    const workspace = sessions(
      runtime.projectClient(hash.slice(1), (path, options) =>
        fetch(origin + path, {
          ...options,
          headers: { ...options?.headers, origin },
        }),
      ),
    )
    t.after(() => workspace.dispose())
    const sessionId = await workspace.start()
    const output = Promise.withResolvers<void>()
    const ended = Promise.withResolvers<number>()
    const session = await agentSession(workspace, {
      sessionId,
      approve: (request) => request.text === "printf 'AGENT_%s\\n' OK",
      receive: (event) => {
        if (
          event.type === 'snapshot' &&
          event.snapshot.visibleLines.some((l) => l.text === 'AGENT_OK')
        )
          output.resolve()
        if (event.type === 'exit') ended.resolve(event.exitCode)
      },
    })
    const agent = session.grant()
    assert.equal(await agent.command('exit 3'), false)
    assert.ok(await agent.command("printf 'AGENT_%s\\n' OK"))
    await output.promise
    session.takeOver()
    assert.equal(await agent.command('exit 3'), false)
    assert.ok(session.send({ type: 'input', text: 'exit 7\r' }))
    assert.equal(await ended.promise, 7)
    assert.equal(session.control, 'closed')
  },
)
