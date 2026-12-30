import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import * as fc from 'fast-check'
import { projectClient } from '../dist/runtime/apps/web/client.mjs'
import type { Action, Provider } from '../packages/session/src/index.ts'
import { generation } from './generation.ts'
import { settled, transportTest } from './settled.ts'

const steps = ['input', 'resize', 'ack', 'notice', 'both replies'] as const
const endings = ['flush', 'lost write', 'lost poll', '404', 'exit'] as const

async function trace(
  schedule: (typeof steps)[number][],
  detachFirst: boolean,
  end: (typeof endings)[number],
) {
  const writes: PromiseWithResolvers<Response>[] = []
  const polls: PromiseWithResolvers<Response>[] = []
  const accepted: Action[] = []
  const sent: Action[] = []
  const seen: string[] = []
  const expected: string[] = []
  const releases: { sent: number; pending: number }[] = []
  const client: Provider = projectClient('test', async (path, init) => {
    if (path === '/open')
      return Response.json({ id: 'one', ready: { type: 'ready' } })
    if (path === '/detach') {
      releases.push({ sent: sent.length, pending: writes.length })
      return Response.json({})
    }
    const reply = Promise.withResolvers<Response>()
    if (path === '/send') {
      sent.push(...JSON.parse(String(init?.body)).events)
      writes.push(reply)
    } else {
      assert.equal(path, '/next')
      polls.push(reply)
    }
    return reply.promise
  })
  const stream = await settled(
    client.open({}, (m) => {
      if (m.type === 'notice') seen.push(m.message)
      if (m.type === 'error') seen.push('error ' + m.message)
      if (m.type === 'exit') seen.push('exit')
    }),
  )
  function write(resize = false) {
    const action: Action = resize
      ? { type: 'resize', cols: 80 + accepted.length, rows: 24 }
      : { type: 'input', text: '界' + accepted.length }
    assert.ok(stream.send(action))
    accepted.push(action)
  }
  async function ack() {
    const reply = Response.json({})
    writes.shift()!.resolve(reply)
    await setImmediate()
    assert.ok(reply.bodyUsed)
  }
  write()
  for (const step of schedule) {
    if (step === 'notice' || step === 'both replies') {
      const message = 'update ' + expected.length
      expected.push(message)
      polls.shift()!.resolve(Response.json([{ type: 'notice', message }]))
      // Fetch can make both replies available before the next browser turn.
      if (step === 'both replies' && writes.length) await ack()
      else await setImmediate()
    } else if (step === 'ack') {
      if (writes.length) await ack()
    } else write(step === 'resize')
    assert.deepEqual(seen, expected)
    assert.deepEqual(sent, accepted.slice(0, sent.length))
    assert.ok(writes.length <= 1)
    assert.equal(polls.length, 1)
  }

  // Every ending races an outstanding write and an unsent tail. Batch
  // boundaries may vary, but a failed prefix must never grow or replay.
  write()
  write(true)
  const prefix = sent.slice()
  assert.ok(prefix.length > 0 && prefix.length < accepted.length)
  assert.deepEqual(prefix, accepted.slice(0, prefix.length))
  assert.equal(writes.length, 1)
  const late = { type: 'input' as const, text: 'late' }
  const release = () =>
    stream.detach().then(
      () => 'ok',
      (e: Error) => e.message,
    )
  const pending = detachFirst ? release() : undefined
  if (pending) assert.equal(stream.send(late), false)
  if (end === 'flush') {
    for (let n = 0; writes.length && n < accepted.length; n++) await ack()
    assert.equal(writes.length, 0)
  } else if (end === 'lost write' || end === 'lost poll') {
    expected.push('error ' + end)
    const requests = end === 'lost write' ? writes : polls
    requests.shift()!.reject(Error(end))
  } else {
    if (end === '404') {
      writes.shift()!.resolve(Response.json({}, { status: 404 }))
      await setImmediate()
      assert.equal(stream.send(late), false)
    }
    expected.push('exit')
    polls.shift()!.resolve(Response.json([{ type: 'exit', exitCode: 0 }]))
  }
  await setImmediate()
  if (end !== 'flush') assert.equal(stream.send(late), false)
  const failed = end === 'lost write' || end === 'lost poll'
  assert.equal(
    await settled(pending ?? release()),
    failed && pending ? end : 'ok',
  )
  assert.equal(stream.send(late), false)
  // Deliver even the replies that crossed cancellation on the wire.
  writes.shift()?.resolve(Response.json({}))
  polls.shift()?.resolve(Response.json([{ type: 'notice', message: 'late' }]))
  await setImmediate()
  assert.deepEqual(seen, expected)
  assert.deepEqual(sent, end === 'flush' ? accepted : prefix)
  if (end === 'flush')
    assert.deepEqual(releases, [{ sent: accepted.length, pending: 0 }])
  else assert.equal(releases.length, failed ? 1 : 0)
  assert.equal(writes.length + polls.length, 0)
}

transportTest(
  'generated browser handoffs flush in order or stop at the last attempted input',
  async () => {
    const schedule = fc.array(fc.constantFrom(...steps), {
      minLength: 3,
      maxLength: 24,
    })
    await fc.assert(
      fc.asyncProperty(
        schedule,
        fc.boolean(),
        fc.constantFrom(...endings),
        trace,
      ),
      {
        ...generation(0x776562),
        examples: [
          [['input', 'resize', 'both replies', 'input', 'ack'], true, 'flush'],
          [['ack', 'resize', 'notice', 'input'], true, 'lost poll'],
          [['input', 'ack', 'notice', 'input'], false, 'lost write'],
          [['notice', 'resize', 'ack'], false, '404'],
          [['input', 'both replies', 'resize'], true, 'exit'],
        ],
      },
    )
  },
)
