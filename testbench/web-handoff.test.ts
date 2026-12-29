import assert from 'node:assert/strict'
import test from 'node:test'
import { projectClient } from '../dist/runtime/apps/web/client.mjs'
import type { Provider } from '../packages/session/src/index.ts'

async function delayedSend() {
  const first = Promise.withResolvers<Response>()
  const poll = Promise.withResolvers<Response>()
  const detached = Promise.withResolvers<void>()
  const calls: string[] = []
  const errors: string[] = []
  const request: typeof fetch = async (path, options) => {
    if (path === '/open')
      return Response.json({ id: 'one', ready: { type: 'ready' } })
    if (path === '/next') return poll.promise
    if (path === '/send') {
      const { events } = JSON.parse(String(options?.body))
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
  return { channel, first, poll, detached, calls, errors }
}

test('detach flushes accepted browser input before releasing control', async () => {
  const { channel, first, calls, errors } = await delayedSend()
  const done = channel.detach()
  assert.equal(channel.send({ type: 'input', text: 'late' }), false)
  first.resolve(Response.json({}))
  await done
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
  await done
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
  await assert.rejects(done, /Lost acknowledgement/)
  assert.deepEqual(calls, ['resize', 'detach'])
  assert.deepEqual(errors, ['Lost acknowledgement'])
})

test('a failed poll releases control without waiting for a stalled send', async () => {
  const { channel, first, poll, detached, calls, errors } = await delayedSend()
  const done = channel.detach()
  poll.reject(new Error('Lost connection'))
  await detached.promise
  await assert.rejects(done, /Lost connection/)
  first.resolve(Response.json({}))
  assert.deepEqual(calls, ['resize', 'detach'])
  assert.deepEqual(errors, ['Lost connection'])
})

test('detach preserves a pending exit when a late send finds the stream gone', async () => {
  const { channel, first, poll, calls, errors } = await delayedSend()
  const done = channel.detach()
  first.resolve(Response.json({}, { status: 404 }))
  await new Promise<void>((resolve) => setImmediate(resolve))
  poll.resolve(Response.json([{ type: 'exit', exitCode: 0 }]))
  await done
  assert.deepEqual(calls, ['resize'])
  assert.deepEqual(errors, [])
})

test('detach reports a failed send instead of claiming handoff succeeded', async () => {
  const { channel, first, calls } = await delayedSend()
  const done = channel.detach()
  first.reject(new Error('Send failed'))
  await assert.rejects(done, /Send failed/)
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
      t.mock.timers.tick(5000)
      assert.ok(signal?.aborted)
      await assert.rejects(done, /detach timed out/i)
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
