import assert from 'node:assert/strict'
import { EventEmitter, on } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import * as fc from 'fast-check'
import runtime from '../dist/runtime/packages/sidecar/host.cjs'
import { startManager } from '../dist/runtime/packages/sidecar/manager.mjs'
import { projectClient } from '../dist/runtime/apps/web/client.mjs'
import type {
  Manager,
  HostEvent,
  SessionInfo,
} from '../packages/sidecar/src/types.ts'
import type { Provider, Action } from '../packages/session/src/index.ts'
import { generation } from './generation.ts'

const host: typeof import('../packages/sidecar/src/host.ts').default = runtime

// Buffer events from the instant open starts. A missing reply fails the trace
// instead of making a shrink attempt wait for the test runner's deadline.
async function open(manager: Manager, id?: string, observe = false) {
  const emitter = new EventEmitter()
  const replies = on(emitter, 'message', { signal: AbortSignal.timeout(5000) })
  const channel = await manager.open(
    (m) => emitter.emit('message', m),
    id,
    undefined,
    { observe },
  )
  async function next<T extends HostEvent['type']>(type: T) {
    const reply = await replies.next()
    assert.ok(!reply.done)
    const event: HostEvent = reply.value[0]
    assert.equal(event.type, type)
    return event as Extract<HostEvent, { type: T }>
  }
  const ready = await next('ready')
  assert.equal(ready.readOnly, observe)
  return { channel, next }
}
type Client = Awaited<ReturnType<typeof open>>

const steps = [
  'write',
  'resize',
  'release',
  'observe',
  'leave',
  'deny',
  'compete',
  'deny resize',
  'deny kill',
] as const

async function trace(actions: (typeof steps)[number][]) {
  const base = realpathSync(mkdtempSync('/tmp/pt-model-'))
  let server: Awaited<ReturnType<typeof startManager>> | undefined
  try {
    const binding = host.projectBinding(base, {
      stateRoot: join(base, 'state'),
    })
    server = await startManager(
      binding.root,
      binding.runId,
      {
        guarded: false,
        cleanOnly: true,
        directory: binding.directory,
        environment: { HOME: join(binding.directory, 'home') },
      },
      [fileURLToPath(new URL('./echo-worker.ts', import.meta.url))],
    )
    const manager: Manager | null = host.connectProject(binding, {
      cleanOnly: true,
      existingOnly: true,
      runId: binding.runId,
    })
    assert.ok(manager)
    let owner: Client = await open(manager)
    const { id, pid } = owner.channel
    const observers: Client[] = []
    let sequence = 1,
      text = '',
      cols = 80,
      rows = 24
    async function checkScreen(client: Client) {
      const frame = await client.next('snapshot')
      assert.equal(frame.sessionId, id)
      assert.equal(frame.sequence, sequence)
      assert.deepEqual(frame.snapshot.visibleLines, [{ row: 0, text }])
      assert.equal(frame.snapshot.cols, cols)
      assert.equal(frame.snapshot.rows, rows)
    }
    await checkScreen(owner)
    for (const step of actions) {
      switch (step) {
        case 'observe':
          if (observers.length < 2) {
            const viewer = await open(manager, id, true)
            observers.push(viewer)
            await checkScreen(viewer)
          }
          break
        case 'leave':
          await observers.pop()?.channel.detach()
          break
        case 'deny resize':
        case 'deny kill':
        case 'deny': {
          const viewer = await open(manager, id, true)
          await checkScreen(viewer)
          assert.ok(
            viewer.channel.send(
              step === 'deny resize'
                ? { type: 'resize', cols: 2, rows: 2 }
                : step === 'deny kill'
                  ? { type: 'kill' }
                  : { type: 'input', text: 'forbidden' },
            ),
          )
          assert.equal((await viewer.next('error')).code, 'READ_ONLY')
          await viewer.channel.closed
          break
        }
        case 'compete':
          await assert.rejects(open(manager, id), { code: 'BUSY' })
          break
        case 'release': {
          const old = owner.channel
          await old.detach()
          assert.equal(old.send({ type: 'input', text: 'late' }), false)
          assert.equal((await manager.list())[0]?.attached, false)
          // Both attempts start with the same free session. Either may win.
          const attempts: PromiseSettledResult<Client>[] =
            await Promise.allSettled([open(manager, id), open(manager, id)])
          const winners = attempts.filter((a) => a.status === 'fulfilled')
          const losers = attempts.filter((a) => a.status === 'rejected')
          assert.equal(winners.length, 1)
          assert.equal(losers.length, 1)
          assert.equal(losers[0]!.reason.code, 'BUSY')
          owner = winners[0]!.value
          assert.equal(owner.channel.pid, pid)
          await checkScreen(owner)
          break
        }
        case 'resize':
        case 'write': {
          if (step === 'resize') {
            cols = 40 + sequence
            rows = 10 + sequence
            assert.ok(owner.channel.send({ type: 'resize', cols, rows }))
          } else {
            const token = String.fromCharCode(65 + sequence)
            text += token
            assert.ok(owner.channel.send({ type: 'input', text: token }))
          }
          sequence++
          await Promise.all([owner, ...observers].map(checkScreen))
          break
        }
      }
      const live: SessionInfo[] = await manager.list()
      assert.equal(live.length, 1)
      const session = live[0]!
      assert.equal(session.id, id)
      assert.equal(session.pid, pid)
      assert.equal(session.attached, true)
      assert.equal(session.observers, observers.length)
      assert.equal(session.cols, cols)
      assert.equal(session.rows, rows)
    }
    assert.ok(owner.channel.send({ type: 'kill' }))
    for (const client of [owner, ...observers]) {
      assert.equal((await client.next('exit')).exitCode, 7)
      await client.channel.closed
    }
    assert.deepEqual(await manager.list(), [])
  } finally {
    await server?.close()
    rmSync(base, { recursive: true, force: true })
  }
}

test('the manager retains one writer and an exact screen across racing handoffs', () =>
  fc.assert(
    fc.property(
      fc.array(fc.constantFrom(...steps), { minLength: 2, maxLength: 20 }),
      trace,
    ),
    {
      ...generation(0x70656572, 10),
      examples: [
        [
          [
            'observe',
            'write',
            'compete',
            'deny',
            'deny resize',
            'deny kill',
            'resize',
            'release',
            'write',
            'leave',
            'release',
          ],
        ],
      ],
    },
  ))

test('browser detach sends every accepted action once before release across batching schedules', () =>
  fc.assert(
    fc.property(
      fc.array(fc.boolean(), { minLength: 1, maxLength: 30 }),
      async (flush) => {
        const expected: Action[] = []
        const received: (Action | string)[] = []
        const poll = Promise.withResolvers<Response>()
        const provider: Provider = projectClient(
          'synthetic',
          async (path, options) => {
            if (path === '/open')
              return Response.json({ id: 's', ready: { type: 'ready' } })
            if (path === '/next') return poll.promise
            if (path === '/send') {
              received.push(...JSON.parse(String(options?.body)).events)
              await setImmediate()
            } else {
              assert.equal(path, '/detach')
              received.push('detach')
              poll.resolve(Response.json([]))
            }
            return Response.json({})
          },
        )
        const channel = await provider.open({}, () => {})
        for (const [index, wait] of flush.entries()) {
          const event: Action = { type: 'input', text: String(index) }
          assert.ok(channel.send(event))
          expected.push(event)
          if (wait) await setImmediate()
        }
        const done = channel.detach()
        assert.equal(channel.send({ type: 'input', text: 'late' }), false)
        await Promise.all([done, channel.detach()])
        assert.deepEqual(received, [...expected, 'detach'])
      },
    ),
    generation(0x62617463, 40),
  ))
