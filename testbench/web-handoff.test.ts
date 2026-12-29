import assert from 'node:assert/strict'
import test from 'node:test'
import { projectClient } from '../dist/runtime/apps/web/client.mjs'
import { settled } from './settled.ts'
import type { Action, Provider } from '../packages/session/src/index.ts'

async function delayedSend() {
  const first = Promise.withResolvers<Response>()
  const poll = Promise.withResolvers<Response>()
  const detached = Promise.withResolvers<void>()
  const calls: string[] = []
  const sent: Action[] = []
  const errors: string[] = []
  const request: typeof fetch = async (path, options) => {
    if (path === '/open')
      return Response.json({ id: 'one', ready: { type: 'ready' } })
    if (path === '/next') return poll.promise
    if (path === '/send') {
      const { events } = JSON.parse(String(options?.body))
      assert.ok(calls.length < 8, 'Repeated browser writes')
      sent.push(...events)
      calls.push(...events.map((event: { type: string }) => event.type))
      if (calls.length === 1) return first.promise
    } else {
      assert.equal(path, '/detach')
      calls.push('detach')
      poll.resolve(Response.json([]))
      detached.resolve()
    }
    return Response.json({})
  }
  const client: Provider = projectClient('test', request)
  const channel = await client.open({}, (event) => {
    if (event.type === 'error') errors.push(event.message)
  })
  assert.ok(channel.send({ type: 'resize', cols: 80, rows: 24 }))
  assert.ok(channel.send({ type: 'input', text: 'pwd\r' }))
  return { channel, first, poll, detached, calls, sent, errors }
}

test('a delayed browser batch preserves each accepted input when its caller reuses the event', async () => {
  const { channel, first, sent } = await delayedSend()
  const action = { type: 'input' as const, text: 'first' }
  assert.ok(channel.send(action))
  action.text = 'second'
  assert.ok(channel.send(action))
  Reflect.deleteProperty(action, 'text')
  const done = channel.detach()
  first.resolve(Response.json({}))
  await settled(done)
  assert.deepEqual(sent, [
    { type: 'resize', cols: 80, rows: 24 },
    { type: 'input', text: 'pwd\r' },
    { type: 'input', text: 'first' },
    { type: 'input', text: 'second' },
  ])
})

for (const [label, observe, readOnly] of [
  ['requested watcher', true, false],
  ['controller', false, false],
  ['gateway-enforced watcher', false, true],
] as const) {
  test(
    'browser access survives edits to options and ready events · ' + label,
    async () => {
      const poll = Promise.withResolvers<Response>()
      const sent: Action[] = []
      const options = { sessionId: crypto.randomUUID(), observe }
      const client: Provider = projectClient('test', async (path, init) => {
        if (path === '/open') {
          assert.deepEqual(JSON.parse(String(init?.body)), {
            sessionId: options.sessionId,
            observe,
          })
          return Response.json({
            id: 'one',
            ready: { type: 'ready', readOnly },
          })
        }
        if (path === '/next') return poll.promise
        if (path === '/send')
          sent.push(...JSON.parse(String(init?.body)).events)
        else {
          assert.equal(path, '/detach')
          poll.resolve(Response.json([]))
        }
        return Response.json({})
      })
      const opening = client.open(options, (event) => {
        if (event.type === 'ready') event.readOnly = !readOnly
      })
      options.observe = !observe && !readOnly
      const channel = await opening
      const input = { type: 'input' as const, text: 'typed' }
      const accepted = channel.send(input)
      await settled(channel.detach())
      const writable = !observe && !readOnly
      assert.equal(accepted, writable)
      assert.deepEqual(sent, writable ? [input] : [])
    },
  )
}

test('detach flushes accepted browser input before releasing control', async () => {
  const { channel, first, calls, errors } = await delayedSend()
  const done = channel.detach()
  assert.equal(channel.send({ type: 'input', text: 'late' }), false)
  first.resolve(Response.json({}))
  await settled(done)
  assert.deepEqual(calls, ['resize', 'input', 'detach'])
  assert.deepEqual(errors, [])
})

test('browser input consumes each acknowledgement before sending the next batch', async () => {
  const { channel, first, calls, errors } = await delayedSend()
  const body = Promise.withResolvers<void>()
  const reply = new Response(
    new ReadableStream({
      async start(controller) {
        await body.promise
        controller.close()
      },
    }),
  )
  first.resolve(reply)
  const done = channel.detach()
  await new Promise<void>((resolve) => setImmediate(resolve))
  const before = [...calls]
  body.resolve()
  await settled(done)
  assert.deepEqual(before, ['resize'])
  assert.equal(reply.bodyUsed, true)
  assert.deepEqual(calls, ['resize', 'input', 'detach'])
  assert.deepEqual(errors, [])
})

test('an interrupted acknowledgement drops queued input without retrying', async () => {
  const { channel, first, calls, errors } = await delayedSend()
  const done = channel.detach()
  first.resolve(
    new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error('Lost acknowledgement'))
        },
      }),
    ),
  )
  await settled(assert.rejects(done, /Lost acknowledgement/))
  assert.deepEqual(calls, ['resize', 'detach'])
  assert.deepEqual(errors, ['Lost acknowledgement'])
})

test('a failed poll releases control without waiting for a stalled send', async () => {
  const { channel, first, poll, detached, calls, errors } = await delayedSend()
  const done = channel.detach()
  poll.reject(new Error('Lost connection'))
  await settled(detached.promise)
  await settled(assert.rejects(done, /Lost connection/))
  first.resolve(Response.json({}))
  assert.deepEqual(calls, ['resize', 'detach'])
  assert.deepEqual(errors, ['Lost connection'])
})

for (const end of [
  { type: 'exit', exitCode: 0 },
  { type: 'error', message: 'Lost session' },
] as const) {
  test(
    'detach preserves a pending ' + end.type + ' after the stream disappears',
    async () => {
      const { channel, first, poll, calls, errors } = await delayedSend()
      const done = channel.detach()
      first.resolve(Response.json({}, { status: 404 }))
      await new Promise<void>((resolve) => setImmediate(resolve))
      poll.resolve(Response.json([end]))
      if (end.type === 'exit') await settled(done)
      else await settled(assert.rejects(done, /Lost session/))
      assert.deepEqual(calls, ['resize'])
      assert.deepEqual(errors, end.type === 'error' ? [end.message] : [])
    },
  )
}

test('detach reports a failed send instead of claiming handoff succeeded', async () => {
  const { channel, first, calls } = await delayedSend()
  const done = channel.detach()
  first.reject(new Error('Send failed'))
  await settled(assert.rejects(done, /Send failed/))
  assert.deepEqual(calls, ['resize', 'detach'])
})

for (const stalled of ['/send', '/detach'] as const) {
  test(
    'a stalled ' + stalled + ' cannot block browser handoff forever',
    async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout'] })
      const stalledResponse = Promise.withResolvers<Response>()
      const poll = Promise.withResolvers<Response>()
      const calls: string[] = []
      const errors: string[] = []
      let signal: AbortSignal | undefined
      const client: Provider = projectClient('test', async (path, options) => {
        if (path === '/open')
          return Response.json({ id: 'one', ready: { type: 'ready' } })
        if (path === '/next') return poll.promise
        calls.push(String(path))
        if (path === stalled) {
          signal = options?.signal ?? undefined
          return stalledResponse.promise
        }
        return Response.json({})
      })
      const channel = await client.open({}, (m) => {
        if (m.type === 'error') errors.push(m.message)
      })
      if (stalled === '/send') {
        assert.ok(channel.send({ type: 'input', text: 'pwd\r' }))
        assert.ok(channel.send({ type: 'input', text: 'second\r' }))
      }
      const done = channel.detach()
      t.mock.timers.tick(4999)
      assert.ok(signal && !signal.aborted)
      t.mock.timers.tick(1)
      assert.ok(signal?.aborted)
      await settled(
        assert.rejects(done, {
          message:
            stalled === '/send'
              ? 'Detach timed out. Input delivery is unknown.'
              : 'Detach timed out.',
        }),
      )
      assert.equal(channel.send({ type: 'input', text: 'late' }), false)
      stalledResponse.resolve(Response.json({}))
      poll.resolve(Response.json([]))
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (stalled === '/send')
        assert.match(errors.join(' '), /delivery.*unknown/i)
      assert.deepEqual(
        calls,
        stalled === '/send' ? ['/send', '/detach'] : ['/detach'],
      )
    },
  )
}
