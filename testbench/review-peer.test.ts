import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openServicePeer } from '../packages/session/src/peer-service.ts'
import {
  frameReader,
  frame,
  publishResponse,
  monitorGrant,
} from '../packages/session/src/peer-http.ts'

test('a fragmented peer message is bounded before a frame allocation', async () => {
  const buffers = [
    ...frame(Uint8Array.of(1, 2, 3)),
    ...frame(Uint8Array.of(4, 5)),
  ].map((byte) => Uint8Array.of(byte))
  const reader = frameReader(async () => buffers.shift() ?? null)
  assert.deepEqual(await reader(3), Uint8Array.of(1, 2, 3))
  await assert.rejects(reader(1))
  const truncated = frameReader(async () => buffers.shift() ?? null)
  await assert.rejects(truncated(10))
  let calls = 0
  const huge = frameReader(async () => {
    calls++
    return Uint8Array.of(255, 255, 255, 255)
  })
  await assert.rejects(huge(65536))
  assert.equal(calls, 1)
})

test('an observing peer cannot submit a write or change the service destination', async () => {
  for (const [path, method] of [
    ['//host.test/a', 'GET'],
    ['http://127.0.0.1/', 'GET'],
    ['/notes', 'POST'],
    ['/notes', 'PATCH'],
  ]) {
    let calls = 0
    const input = [
      frame(
        new TextEncoder().encode(
          JSON.stringify({ version: 1, path, method, type: '', size: 0 }),
        ),
      ),
    ]
    const controller = new AbortController()
    await assert.rejects(
      publishResponse(
        {
          read: async () => input.shift() ?? null,
          write: async () => {},
          end: async () => {},
        },
        controller,
        'observe',
        async () => {
          calls++
          return new Response()
        },
      ),
    )
    assert.equal(calls, 0)
  }
})

test('expired and malformed peer grants cannot load assets or contact a relay', async () => {
  const base = {
    role: 'receive',
    assets: '/potty/',
    relay: 'https://example.invalid',
    expiresAt: Date.now() + 60000,
  } as const
  await assert.rejects(
    openServicePeer({ ...base, access: 'admin' as 'observe' }),
    /access/i,
  )
  await assert.rejects(openServicePeer({ ...base, expiresAt: 0 }), /expir/i)
  await assert.rejects(
    openServicePeer({ ...base, expiresAt: Date.now() + 3601000 }),
    /expir/i,
  )
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    openServicePeer({ ...base, signal: controller.signal }),
    { name: 'AbortError' },
  )
})
const control = (message: unknown) =>
  frame(new TextEncoder().encode(JSON.stringify(message)))

test('a live permission stream cannot invoke the HTTP handler or add application data', async () => {
  for (const info of [
    { version: 2, operation: 'watch' },
    { version: 2, operation: 'watch', path: '/api', method: 'POST' },
    { version: 2, operation: 'admin' },
  ]) {
    const controller = new AbortController()
    const input = [control(info), frame(Uint8Array.of(0))]
    const sent: Uint8Array[] = []
    let calls = 0
    let grants = 0
    try {
      await assert.rejects(
        publishResponse(
          {
            read: async () => input.shift() ?? null,
            write: async (bytes) => {
              sent.push(bytes)
            },
            end: async () => {},
          },
          controller,
          'observe',
          async () => {
            calls++
            return new Response()
          },
          () => {
            grants++
          },
        ),
      )
    } finally {
      controller.abort()
    }
    const accepted = info.operation === 'watch' && !info.path
    assert.equal(grants, Number(accepted))
    assert.deepEqual(
      sent,
      accepted ? [control({ version: 2, access: 'observe' })] : [],
    )
    assert.equal(calls, 0)
  }
})

test('receivers validate the grant and require explicit access on both sides', async () => {
  for (const message of [
    { version: 2, access: 'observe' },
    { version: 2, access: 'interactive' },
    { version: 2, access: 'interactive', path: '/api' },
    { version: 1, access: 'interactive' },
    { version: 2, access: 'admin' },
    null,
  ]) {
    for (const ceiling of ['observe', 'interactive'] as const) {
      const controller = new AbortController()
      const input = [control(message), frame(Uint8Array.of(0))]
      const sent: Uint8Array[] = []
      const opening = monitorGrant(
        {
          read: async () => input.shift() ?? null,
          write: async (bytes) => {
            sent.push(bytes)
          },
        },
        ceiling,
        controller.signal,
      )
      try {
        if (
          message?.version === 2 &&
          !message.path &&
          ['observe', 'interactive'].includes(message.access)
        ) {
          const grant = await opening
          assert.equal(
            grant.access,
            ceiling === 'observe' ? 'observe' : message.access,
          )
          await assert.rejects(grant.closed)
        } else await assert.rejects(opening)
        assert.deepEqual(sent[0], control({ version: 2, operation: 'watch' }))
      } finally {
        controller.abort()
      }
    }
  }
})
test('monitor pulses are backpressured, rate limited and stop on abort', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const cycle = () => new Promise((resolve) => setImmediate(resolve))
  const controller = new AbortController()
  let reads = 0
  let writes = 0
  const ack = Promise.withResolvers<Uint8Array>()
  const grant = await monitorGrant(
    {
      async read() {
        reads++
        if (reads === 1) return control({ version: 2, access: 'observe' })
        if (reads === 3) return ack.promise
        return frame(Uint8Array.of(1))
      },
      async write() {
        writes++
      },
    },
    'observe',
    controller.signal,
  )
  await cycle()
  assert.equal(writes, 2)
  assert.equal(reads, 2)
  t.mock.timers.tick(4999)
  await cycle()
  assert.equal(writes, 2)
  t.mock.timers.tick(1)
  await cycle()
  assert.equal(writes, 3)
  assert.equal(reads, 3)
  t.mock.timers.tick(20000)
  await cycle()
  assert.equal(writes, 3)
  ack.resolve(frame(Uint8Array.of(1)))
  await cycle()
  assert.equal(writes, 4)
  controller.abort()
  await assert.rejects(grant.closed, { name: 'AbortError' })
  t.mock.timers.tick(20000)
  await cycle()
  assert.equal(writes, 4)
})
