import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { projectClient } from '../dist/runtime/apps/web/client.mjs'
import { assertNoDeadlines, settled } from './settled.ts'
import type { Action, Event, Provider } from '../packages/session/src/index.ts'

const key = 'fixture'
const view = { id: 'one', ready: { type: 'ready', readOnly: false } }

for (const end of [
  { type: 'exit', exitCode: 0 },
  { type: 'error', message: 'lost' },
] as const) {
  test('the web stream is closed before delivering ' + end.type, async () => {
    const poll = Promise.withResolvers<Response>()
    const calls: string[] = []
    let signal: AbortSignal | undefined
    const client: Provider = projectClient(key, async (path, init) => {
      calls.push(String(path))
      if (path === '/open') return Response.json(view)
      if (path === '/next' && calls.length === 2) {
        signal = init?.signal ?? undefined
        return poll.promise
      }
      throw Error('Request after final event')
    })
    let accepted: boolean | undefined
    const events: Event[] = []
    const channel = await client.open({}, (m) => {
      events.push(m)
      if (m.type === end.type) {
        accepted = channel.send({ type: 'kill' })
      }
    })
    poll.resolve(Response.json([end, { type: 'notice', message: 'late' }]))
    await setImmediate()
    assert.equal(accepted, false)
    assert.ok(signal?.aborted)
    assert.deepEqual(events, [view.ready, end])
    assert.equal(channel.send({ type: 'kill' }), false)
    await settled(channel.detach())
    assert.deepEqual(calls, ['/open', '/next'])
  })
}

test('a released viewer cannot receive the remainder of an incoming batch', async () => {
  const poll = Promise.withResolvers<Response>()
  const calls: string[] = []
  const client: Provider = projectClient(key, async (path) => {
    calls.push(String(path))
    if (path === '/open') return Response.json(view)
    if (path === '/next' && calls.length === 2) return poll.promise
    if (path === '/detach') return Response.json({})
    throw Error('Unexpected request')
  })
  const seen: string[] = []
  const channel = await client.open({}, (event) => {
    if (event.type === 'notice') {
      seen.push(event.message)
      void channel.detach()
    }
  })
  poll.resolve(
    Response.json([
      { type: 'notice', message: 'first' },
      { type: 'notice', message: 'late' },
    ]),
  )
  await setImmediate()
  assert.deepEqual(seen, ['first'])
  await settled(channel.detach())
  assert.deepEqual(calls, ['/open', '/next', '/detach'])
})

test('project requests stay on the gateway, use only its capability and verify transcript ownership', async () => {
  const overview = { mode: 'host', project: 'demo', sessions: [] }
  const transcript = { text: 'saved', truncated: false }
  const failures = [
    Response.json({ message: 'Session limit reached' }, { status: 429 }),
    new Response('unavailable', { status: 503 }),
    Response.json(null, { status: 502 }),
    Response.json({ message: ['unusable'] }, { status: 500 }),
  ]
  const client: Provider = projectClient(key, async (path, init) => {
    assert.equal(init?.method, 'POST')
    assert.deepEqual(init.headers, {
      authorization: 'Bearer fixture',
      'content-type': 'application/json',
    })
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    const body = JSON.parse(String(init.body))
    if (path === '/list') {
      assert.deepEqual(body, {})
      return failures.shift() ?? Response.json(overview)
    }
    assert.equal(path, '/transcript')
    assert.ok(body.sessionId === 'one' || body.sessionId === 'other')
    return Response.json({ sessionId: 'one', transcript })
  })
  for (const [status, message] of [
    [429, 'Session limit reached'],
    [503, 'Connection refused (503)'],
    [502, 'Connection refused (502)'],
    [500, 'Connection refused (500)'],
  ] as const)
    await assert.rejects(client.list(), { status, message })
  assert.deepEqual(await client.list(), overview)
  assert.deepEqual(await client.transcript!('one'), transcript)
  await assert.rejects(client.transcript!('other'), /Unexpected transcript/)
})

// The size includes the comma reserved for each action in the JSON batch.
function input(bytes: number): Action {
  const available =
    bytes - Buffer.byteLength(JSON.stringify({ type: 'input', text: '' })) - 1
  return {
    type: 'input',
    text: '界'.repeat(Math.floor(available / 3)) + 'x'.repeat(available % 3),
  }
}

for (const [label, count, size, refused] of [
  ['a 129th action', 128, 50, 32],
  ['a fifth action after exactly 65000 bytes', 4, 16250, 32],
  ['a batch one UTF-8 byte over budget', 3, 16250, 16251],
] as const) {
  test('the web queue refuses ' + label, async () => {
    const poll = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<Response>()
    const events: Event[] = []
    const calls: string[] = []
    let cancelled = false
    const client: Provider = projectClient(key, async (path, init) => {
      calls.push(String(path))
      if (path === '/open') return Response.json(view)
      if (path === '/next' && calls.length === 2) return poll.promise
      if (path === '/send' && calls.length === 3) {
        init!.signal!.onabort = () => {
          cancelled = true
        }
        return started.promise
      }
      assert.equal(path, '/detach')
      assert.equal(init?.signal?.aborted, false)
      // The stream has already failed. A cleanup error must not replace
      // the first error or reach another viewer.
      if (count === 3) throw Error('Already released')
      return Response.json({})
    })
    const channel = await client.open({}, (e) => events.push(e))
    assert.ok(channel.send(input(32)))
    for (let i = 0; i < count; i++) assert.ok(channel.send(input(size)))
    assert.equal(channel.send(input(refused)), false)
    assert.ok(cancelled)
    started.reject(Error('Late failed write'))
    poll.resolve(Response.json([{ type: 'notice', message: 'late' }]))
    await setImmediate()
    assert.deepEqual(events, [
      view.ready,
      { type: 'error', message: 'Input queue full. Reconnect to continue.' },
    ])
    assert.deepEqual(calls, ['/open', '/next', '/send', '/detach'])
  })
}

test('completed browser sends free the entire byte budget before another full batch', async () => {
  const batches: Action[][] = []
  const poll = Promise.withResolvers<Response>()
  const client: Provider = projectClient(key, async (path, init) => {
    if (path === '/open') return Response.json(view)
    if (path === '/next') return poll.promise
    const body = JSON.parse(String(init?.body))
    if (path === '/send') {
      assert.equal(body.id, view.id)
      assert.ok(batches.length < 4)
      batches.push(body.events)
    } else {
      assert.equal(path, '/detach')
      assert.deepEqual(body, { id: view.id })
      poll.resolve(Response.json([]))
    }
    return Response.json({})
  })
  const stream = await client.open({}, () => {})
  const batch = [input(16250), input(16250), input(16250), input(16250)]
  for (let i = 0; i < 2; i++) {
    assert.ok(stream.send(input(32)))
    for (const action of batch) assert.ok(stream.send(action))
    await setImmediate()
  }
  assert.deepEqual(batches, [[input(32)], batch, [input(32)], batch])
  await settled(stream.detach())
})

test('row negotiation recovers from a missing revision, then stops at exit', async () => {
  const snapshot = {
    cols: 4,
    rows: 2,
    isAltScreen: false,
    cursorRow: 0,
    cursorCol: 0,
    cursorVisible: true,
    cells: [],
    visibleLines: [
      { row: 0, text: 'A' },
      { row: 1, text: '' },
    ],
  }
  const frame = {
    type: 'snapshot',
    sessionId: 'session',
    sequence: 1,
    snapshot,
  }
  const patch = {
    ...frame,
    type: 'rows',
    base: 1,
    sequence: 2,
    snapshot: { ...snapshot, visibleLines: [{ row: 1, text: 'B' }] },
  }
  const polls = [
    [frame],
    [patch],
    [{ ...patch, base: 3, sequence: 4 }],
    [
      { ...frame, sequence: 4 },
      { type: 'notice', message: 'done' },
      { type: 'exit', exitCode: 0 },
    ],
  ]
  const sent: object[] = []
  const client: Provider = projectClient(key, async (path, init) => {
    if (path === '/open') return Response.json({ ...view, frames: 'rows-v1' })
    assert.equal(path, '/next')
    sent.push(JSON.parse(String(init?.body)))
    assert.ok(polls.length)
    return Response.json(polls.shift())
  })
  const seen: string[] = []
  await client.open({}, (event) => {
    seen.push(
      event.type === 'snapshot'
        ? event.snapshot.visibleLines.map((l) => l.text).join('')
        : event.type,
    )
  })
  await setImmediate()
  assert.deepEqual(
    sent,
    [0, 1, 2, 0].map((base) => ({ id: view.id, base })),
  )
  assert.deepEqual(seen, ['ready', 'A', 'AB', 'A', 'notice', 'exit'])
})

test('an update without a base fails the stream even while a detach is pending', async () => {
  const calls: string[] = []
  const poll = Promise.withResolvers<Response>()
  const started = Promise.withResolvers<Response>()
  const client: Provider = projectClient(key, async (path, init) => {
    calls.push(String(path))
    if (path === '/open') return Response.json(view)
    if (path === '/send') return started.promise
    if (path === '/next' && calls.length === 2) {
      assert.deepEqual(JSON.parse(String(init?.body)), { id: view.id })
      return poll.promise
    }
    assert.equal(path, '/detach')
    return Response.json({})
  })
  const errors: string[] = []
  const channel = await client.open({}, (m) => {
    if (m.type === 'error') errors.push(m.message)
  })
  assert.ok(channel.send(input(32)))
  const done = channel.detach()
  assert.equal(channel.detach(), done)
  poll.resolve(Response.json([{ type: 'rows', base: 1 }]))
  await settled(assert.rejects(done, /Missing base screen/))
  started.resolve(Response.json({}))
  await setImmediate()
  assert.deepEqual(errors, ['Missing base screen'])
  assert.deepEqual(calls, ['/open', '/next', '/send', '/detach'])
})

for (const failed of [false, true])
  test(
    'detach stops polling and clears its deadline on ' +
      (failed ? 'refusal' : 'success'),
    async (t) => {
      t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
      const poll = Promise.withResolvers<Response>()
      let signal: AbortSignal | undefined
      const client: Provider = projectClient(key, async (path, init) => {
        if (path === '/open') return Response.json(view)
        if (path === '/next') {
          signal = init?.signal ?? undefined
          return poll.promise
        }
        assert.equal(path, '/detach')
        assert.deepEqual(JSON.parse(String(init?.body)), { id: view.id })
        assert.equal(init?.signal, signal)
        assert.equal(signal?.aborted, false)
        if (failed) throw Error('Release refused')
        return Response.json({})
      })
      const channel = await client.open({}, () => {})
      const done = channel.detach()
      assert.equal(done, channel.detach())
      if (failed) await settled(assert.rejects(done, /Release refused/))
      else await settled(done)
      assert.ok(signal?.aborted)
      poll.resolve(Response.json([]))
      assertNoDeadlines(t)
    },
  )
