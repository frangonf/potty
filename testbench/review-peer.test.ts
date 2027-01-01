import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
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
    expiresAt: Date.now() + 600000,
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

// Replace only the WASM transport. Both ends run the real SDK over paired
// in-memory sockets, including the framing, limits and grant monitor.
const transport = `
  const peers = new Map()
  let count = 0
  function pipe() {
    const chunks = []
    let wake = () => {}
    let done = false
    return {
      async read() {
        while (!chunks.length && !done) await new Promise((r) => { wake = r })
        return chunks.shift() ?? null
      },
      write(bytes) { chunks.push(bytes.slice()); wake() },
      end() { done = true; wake() },
    }
  }
  function sockets() {
    const a = pipe(), b = pipe()
    const side = (input, output) => ({
      connected: async () => {},
      read: input.read,
      write: async (bytes) => output.write(bytes),
      end: async () => output.end(),
      close() { input.end(); output.end() },
    })
    return [side(a, b), side(b, a)]
  }
  export default async function () {}
  export async function start() {
    const id = String(++count).padStart(64, '0')
    const queue = []
    let wake, fail, remote
    peers.set(id, (socket) => { queue.push(socket); wake?.() })
    return {
      id: () => id,
      pair(other) { remote = other },
      async dial() {
        const [near, far] = sockets()
        peers.get(remote)(far)
        return near
      },
      async accept() {
        while (!queue.length)
          await new Promise((resolve, reject) => { wake = resolve; fail = reject })
        return queue.shift()
      },
      async close() { fail?.(Error('closed')) },
    }
  }
`

async function pairPeers(
  t: TestContext,
  serve: (request: Request) => Promise<Response>,
) {
  const origin = 'http://127.0.0.1:5180'
  const hooks = registerHooks({
    resolve: (specifier, context, next) =>
      specifier === origin + '/potty/iroh.js'
        ? { url: specifier, format: 'module', shortCircuit: true }
        : next(specifier, context),
    load: (url, context, next) =>
      url === origin + '/potty/iroh.js'
        ? { source: transport, format: 'module', shortCircuit: true }
        : next(url, context),
  })
  const globals = {
    location: new URL(origin),
    isSecureContext: true,
  }
  for (const [name, value] of Object.entries(globals))
    Object.defineProperty(globalThis, name, { value, configurable: true })
  t.after(() => {
    hooks.deregister()
    for (const name of Object.keys(globals))
      Reflect.deleteProperty(globalThis, name)
  })
  const base = {
    assets: '/potty/',
    relay: 'https://relay.invalid',
    expiresAt: Date.now() + 600000,
  }
  const publisher = await openServicePeer({
    ...base,
    role: 'publish',
    access: 'observe',
    serve,
  })
  const receiver = await openServicePeer({
    ...base,
    role: 'receive',
    access: 'observe',
  })
  t.after(() => Promise.all([publisher.close(), receiver.close()]))
  await publisher.pair(receiver.id)
  await receiver.pair(publisher.id)
  return { publisher, receiver }
}

test(
  'a page can request more files at once than the publisher accepts',
  { timeout: 10000 },
  async (t) => {
    const release = Promise.withResolvers<void>()
    const served: string[] = []
    let active = 0
    let peak = 0
    const { receiver } = await pairPeers(t, async (request) => {
      served.push(new URL(request.url).pathname)
      peak = Math.max(peak, ++active)
      await release.promise
      active--
      return new Response(request.url)
    })
    const load = (path: string, signal?: AbortSignal) =>
      receiver.fetch!(new Request('http://localhost' + path, { signal }))
    const files = Array.from({ length: 12 }, (_, i) => '/asset-' + i)
    const page = files.map(async (path) => (await load(path)).text())
    const navigation = new AbortController()
    const cancelled = load('/cancelled', navigation.signal)
    navigation.abort()
    await assert.rejects(cancelled, { name: 'AbortError' })
    await t.waitFor(() => assert.equal(served.length, 4))
    release.resolve()
    assert.deepEqual(
      await Promise.all(page),
      files.map((path) => 'http://localhost' + path),
    )
    assert.deepEqual(served, files)
    assert.equal(peak, 4)
    // Revocation must also settle requests that never got a slot.
    const pending = Promise.allSettled(files.map((path) => load(path)))
    await receiver.close()
    for (const { status } of await pending) assert.equal(status, 'rejected')
  },
)

test(
  'a request stops waiting when live streams keep every slot',
  { timeout: 10000 },
  async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const streams: ReadableStreamDefaultController<Uint8Array>[] = []
    const { receiver } = await pairPeers(
      t,
      async () =>
        new Response(
          new ReadableStream({
            start: (controller) => void streams.push(controller),
          }),
        ),
    )
    const load = () => receiver.fetch!(new Request('http://localhost/events'))
    const readers = (await Promise.all([1, 2, 3, 4].map(load))).map((r) =>
      r.body!.getReader(),
    )
    const events = async () => {
      for (const stream of streams) stream.enqueue(new Uint8Array([1]))
      for (const reader of readers)
        assert.equal((await reader.read()).value?.length, 1)
    }
    // Small steps let the grant monitor keep up with the mocked clock.
    const pass = async (seconds: number) => {
      for (let i = 0; i < seconds; i++) {
        t.mock.timers.tick(1000)
        await new Promise((resolve) => setImmediate(resolve))
      }
    }
    let settled = false
    const waiting = load().finally(() => (settled = true))
    const refused = assert.rejects(waiting, /waiting for a slot/)
    // Each event renews the streams, but not the request behind them.
    await pass(40)
    await events()
    assert.equal(settled, false)
    await pass(20)
    await refused
    await events()
    // A later request still gets the next free slot.
    const next = load()
    streams[0]!.close()
    assert.equal((await readers[0]!.read()).done, true)
    assert.equal((await next).status, 200)
    assert.equal(streams.length, 5)
  },
)

test(
  'a request can follow a cancelled one before the publisher sees it end',
  { timeout: 10000 },
  async (t) => {
    let active = 0
    let peak = 0
    const { receiver } = await pairPeers(t, async () => {
      peak = Math.max(peak, ++active)
      return new Response(new ReadableStream({ cancel: () => void active-- }))
    })
    const load = () => receiver.fetch!(new Request('http://localhost/events'))
    let open = await Promise.all([1, 2, 3, 4].map(load))
    // A navigation drops every stream and requests the next page at once.
    for (let i = 0; i < 5; i++) {
      const next = [1, 2, 3, 4].map(load)
      for (const { body } of open) void body!.cancel()
      open = await Promise.all(next)
      for (const { status } of open) assert.equal(status, 200)
    }
    assert.equal(peak, 4)
  },
)

test(
  'a publisher still refuses a peer that exceeds its limit',
  { timeout: 10000 },
  async (t) => {
    let served = 0
    const { publisher, receiver } = await pairPeers(t, async () => {
      served++
      return new Response(new ReadableStream())
    })
    const load = () => receiver.fetch!(new Request('http://localhost/events'))
    await Promise.all([1, 2, 3, 4].map(load))
    // Dial directly, past the queue a regular receiver applies to itself.
    const entry = 'http://127.0.0.1:5180/potty/iroh.js'
    const link = await (await import(entry)).start()
    link.pair(publisher.id)
    const socket = await link.dial()
    assert.equal(await socket.read(), null)
    assert.equal(served, 4)
  },
)
