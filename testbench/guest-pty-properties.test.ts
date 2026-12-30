import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import * as fc from 'fast-check'
import { generation } from './generation.ts'
import { ptyProvider as runtime } from '../dist/runtime/packages/session/pty.mjs'
import { loadWasm } from '../dist/runtime/packages/sidecar/vt.mjs'
import type {
  Action,
  Channel,
  Event,
  SessionInfo,
} from '../packages/session/src/index.ts'
import type { GuestPty } from '../packages/session/src/types.ts'
import type { CreateTerminal } from '../packages/sidecar/src/types.ts'

const ptyProvider =
  runtime as typeof import('../packages/session/src/pty.ts').ptyProvider
const createTerminal = (await loadWasm()).createTerminal as CreateTerminal

// The engine and provider are real. Control only the byte source, write
// completion and child exit so that each schedule has a reproducible result.
function fixture(write?: GuestPty['write']) {
  const calls: string[] = []
  const ended = Promise.withResolvers<Awaited<GuestPty['ended']>>()
  let output!: ReadableStreamDefaultController<Uint8Array>
  let closed = false
  function finish(result: Awaited<GuestPty['ended']>) {
    if (closed) return
    closed = true
    output.close()
    ended.resolve(result)
  }
  const provider = ptyProvider({
    project: 'fixture',
    createTerminal,
    initialSize: { cols: 30, rows: 6 },
    async spawn() {
      return {
        pid: 3,
        output: new ReadableStream({
          start(c) {
            output = c
          },
        }),
        ended: ended.promise,
        async write(data) {
          calls.push(
            typeof data === 'string' ? data : new TextDecoder().decode(data),
          )
          await write?.(data)
        },
        resize(cols, rows) {
          calls.push(cols + 'x' + rows)
        },
        async close() {
          finish({ type: 'closed' })
        },
      }
    },
  })
  return {
    provider,
    calls,
    finish,
    emit: (text: string) => output.enqueue(new TextEncoder().encode(text)),
  }
}

const actions = [
  'input',
  'key',
  'paste',
  'refuse',
  'resize',
  'rename',
  'observe',
  'leave',
  'release',
  'claim',
  'deny',
  'output',
  'view',
] as const

async function trace(steps: (typeof actions)[number][]) {
  const { provider, calls, finish, emit } = fixture()
  const expected: string[] = []
  const viewers: Channel[] = []
  const retired: Channel[] = []
  const events: Event[] = []
  const receive = (event: Event) => events.push(event)
  let owner: Channel | undefined = await provider.open(
    { argv: ['/bin/task'] },
    receive,
  )
  const id = (await provider.list()).sessions[0]!.id
  const options = { sessionId: id }
  let cols = 30,
    name = 'task',
    marker = ''
  try {
    for (const step of steps) {
      switch (step) {
        case 'observe':
          if (viewers.length < 7)
            viewers.push(
              await provider.open({ ...options, observe: true }, () => {}),
            )
          break
        case 'leave':
          await viewers.pop()?.detach()
          break
        case 'release':
          if (owner) {
            await owner.detach()
            retired.push(owner)
            owner = undefined
          }
          break
        case 'claim':
          if (owner)
            await assert.rejects(
              provider.open(options, receive),
              /already controlled/,
            )
          else owner = await provider.open(options, receive)
          break
        case 'deny':
          for (const peer of viewers.concat(retired)) {
            for (const action of [
              { type: 'kill' },
              { type: 'resize', cols: 12, rows: 4 },
              { type: 'input', text: 'denied' },
            ] satisfies Action[])
              assert.equal(peer.send(action), false)
          }
          break
        case 'input':
          if (owner) {
            assert.ok(owner.send({ type: 'input', text: 'α' }))
            expected.push('α')
          }
          break
        case 'key':
          if (owner) {
            for (const action of ['press', 'repeat', 'release'] as const)
              assert.ok(
                owner.send({
                  type: 'key',
                  action,
                  code: 'KeyX',
                  text: 'x',
                  mods: 0,
                }),
              )
            expected.push('x', 'x')
          }
          break
        case 'paste':
          if (owner) {
            assert.ok(owner.send({ type: 'paste', text: 'hello' }))
            expected.push('hello')
          }
          break
        case 'refuse':
          if (owner) {
            assert.ok(owner.send({ type: 'paste', text: 'line\n' }))
            assert.equal(events.at(-1)?.type, 'notice')
          }
          break
        case 'rename':
          if (owner) {
            assert.ok(owner.send({ type: 'rename', name: 'Renamed' }))
            name = 'Renamed'
          }
          break
        case 'resize':
          if (owner) {
            cols = cols === 30 ? 34 : 30
            const resize = { type: 'resize' as const, cols, rows: 6 }
            assert.ok(owner.send(resize))
            assert.ok(owner.send(resize))
            expected.push(cols + 'x6')
          }
          break
        case 'output':
          marker = marker === 'A' ? 'B' : 'A'
          emit('\r' + marker)
          await setImmediate()
          break
        case 'view':
          if (owner) {
            assert.ok(owner.send({ type: 'focus', focused: true }))
            assert.ok(owner.send({ type: 'scroll', delta: -1 }))
            assert.ok(
              owner.send({
                type: 'mouse',
                action: 'press',
                button: 'left',
                x: cols,
                y: 0,
                mods: 0,
              }),
            )
          }
          break
      }
      const session: SessionInfo | undefined = (await provider.list())
        .sessions[0]
      assert.ok(session)
      assert.equal(session.id, id)
      assert.equal(session.attached, !!owner)
      assert.equal(session.observers, viewers.length)
      assert.equal(session.name, name)
      assert.equal(session.cols, cols)
      assert.deepEqual(calls, expected)
    }
    if (owner && viewers.length === 7) await viewers.pop()!.detach()
    const last: Event[] = []
    const watch = await provider.open({ ...options, observe: true }, (m) =>
      last.push(m),
    )
    const snapshot = last.at(-1)
    assert.ok(snapshot?.type === 'snapshot')
    assert.equal(snapshot.sessionId, id)
    assert.equal(snapshot.snapshot.cols, cols)
    if (marker) assert.equal(snapshot.snapshot.visibleLines[0]?.text, marker)
    finish({ type: 'exit', code: 9 })
    await setImmediate()
    assert.equal(last.at(-1)?.type, 'exit')
    assert.equal(watch.send({ type: 'kill' }), false)
    if (owner) assert.equal(owner.send({ type: 'kill' }), false)
    const result = await provider.list()
    assert.equal(result.sessions.length, 0)
    assert.equal(result.history?.[0]?.exitCode, 9)
    await assert.rejects(provider.open(options, receive), /Unknown session/)
  } finally {
    await provider.dispose()
  }
}

test('guest PTY preserves the controller, geometry and bytes through generated viewer changes', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom(...actions), { minLength: 4, maxLength: 40 }),
      trace,
    ),
    {
      ...generation(0x67707479, 48),
      examples: [
        [
          [
            'input',
            'observe',
            'release',
            'deny',
            'output',
            'claim',
            'resize',
            'key',
            'paste',
            'refuse',
            'leave',
          ],
        ],
      ],
    },
  )
})

test('pending PTY writes keep their byte budget through handoff and a failed write ends the session once', async () => {
  const gate = Promise.withResolvers<void>()
  const { provider, calls } = fixture(() => gate.promise)
  const events: Event[] = []
  const old = await provider.open({}, () => {})
  const sessionId = (await provider.list()).sessions[0]!.id
  const input = { type: 'input' as const, text: '界'.repeat(5461) + 'x' }
  for (let i = 0; i < 4; i++) assert.ok(old.send(input))
  await old.detach()
  const next = await provider.open({ sessionId }, (event) => events.push(event))
  assert.throws(
    () => next.send({ type: 'input', text: 'x' }),
    /Input queue full/,
  )
  assert.equal(calls.length, 4)
  gate.reject(Error('PTY write failed'))
  await setImmediate()
  assert.equal(events.filter((event) => event.type === 'error').length, 1)
  assert.equal(next.send(input), false)
  assert.equal((await provider.list()).sessions.length, 0)
  await provider.dispose()
})
