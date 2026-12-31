import assert from 'node:assert/strict'
import { once, type EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { test, type TestContext } from 'node:test'
import { startConnection, connectCommand } from '../apps/cli/src/connect.ts'
import { pairService, inspectPairing } from '../packages/network/src/connect.ts'
import { viteReviewProxy } from '../packages/network/src/connect-proxy.ts'
import { pairedSocket } from '../packages/network/src/connect-ws.ts'

const Socket = createRequire(import.meta.url)('ws') as new (
  url: string,
  options: { headers: Record<string, string>; handshakeTimeout: number },
) => EventEmitter & {
  send(data: string | Uint8Array): void
  close(): void
  terminate(): void
}
const origin = 'http://127.0.0.1:5180'
const wsPath = '/api/echo'
const defaults = {
  mode: 'connect' as const,
  origin,
  port: 0,
  clientOrigin: 'http://127.0.0.1:5173',
}
const serve = async () => new Response('Still authorized')
const inert = {
  path: wsPath,
  async open() {
    throw Error('unused')
  },
}

test('a writable WebSocket requires a new invitation, distinct consent and one canonical guest path', async (t) => {
  for (const path of [
    '',
    '/api',
    '/api/',
    '/other',
    '/api/echo/',
    '/api/x?y=z',
    '/api/x#foo',
    '/api/a%2fb',
    '/api/a/../b',
    '/api//a',
    '/api/.',
    '/api/*',
    '/api/back\\slash',
    '/api/' + 'x'.repeat(256),
  ]) {
    await assert.rejects(startConnection({ ...defaults, wsPath: path }))
    assert.throws(() =>
      viteReviewProxy({
        origin: defaults.clientOrigin,
        port: 8000,
        key: 'a'.repeat(43),
        wsPath: path,
      }),
    )
  }
  await assert.rejects(
    connectCommand('share', [
      '--origin',
      origin,
      '--port',
      '8000',
      '--ws-path',
      wsPath,
    ]),
  )
  await assert.rejects(
    connectCommand('connect', [
      '--origin',
      origin,
      '--port',
      '8000',
      '--client-origin',
      defaults.clientOrigin,
      '--ws-path',
      wsPath,
      '--ws-path',
      wsPath,
    ]),
  )
  const bridge = await startConnection({ ...defaults, wsPath })
  t.after(bridge.close)
  assert(bridge.code.startsWith('potty2.'))
  assert.equal(inspectPairing(bridge.code).wsPath, wsPath)
  assert.throws(() => inspectPairing(bridge.code.replace('potty2.', 'potty1.')))
  const signal = new AbortController().signal
  await assert.rejects(pairService(bridge.code, { serve, signal }), /WebSocket/)
  await assert.rejects(
    pairService(bridge.code, {
      serve,
      signal,
      webSocket: { ...inert, path: '/api/else' },
    }),
    /WebSocket/,
  )
  await assert.rejects(
    pairService(bridge.code, { serve, webSocket: inert }),
    /WebSocket/,
  )
  const http = await startConnection(defaults)
  t.after(http.close)
  await assert.rejects(
    pairService(http.code, { serve, signal, webSocket: inert }),
    /WebSocket/,
  )
})

async function lab(t: TestContext, ttl = 30) {
  const request = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    if (!headers.has('origin')) headers.set('origin', origin)
    return request(url, { ...init, headers })
  })
  const vite = createServer()
  vite.listen(0, '127.0.0.1')
  await once(vite, 'listening')
  const addr = vite.address()
  assert(addr && typeof addr === 'object')
  const clientOrigin = 'http://127.0.0.1:' + addr.port
  const helper = await startConnection({
    ...defaults,
    ttl,
    clientOrigin,
    wsPath,
  })
  const plugin = viteReviewProxy({
    origin: clientOrigin,
    port: helper.port,
    key: helper.clientKey!,
    wsPath,
  })
  plugin.configureServer({
    httpServer: vite,
    config: plugin.config(),
    middlewares: { use() {} },
  })
  t.after(() => {
    plugin.closeBundle()
    vite.close()
    helper.close()
  })
  const state: { channel?: MessagePort; hold?: boolean; opening?: boolean } = {}
  const frames: unknown[] = []
  const stops: AbortSignal[] = []
  const lifetime = new AbortController()
  const link = await pairService(helper.code, {
    signal: lifetime.signal,
    serve,
    webSocket: {
      path: wsPath,
      async open(channel, signal) {
        state.channel = channel
        stops.push(signal)
        channel.onmessage = ({ data }) => {
          frames.push(data)
          if (data.type === 'data' && !state.hold)
            channel.postMessage({ type: 'ack' })
        }
        if (!state.opening) channel.postMessage({ type: 'open', protocol: '' })
        await new Promise<void>((resolve) =>
          signal.addEventListener(
            'abort',
            () => {
              channel.close()
              resolve()
            },
            { once: true },
          ),
        )
      },
    },
  })
  t.after(link.close)
  function socket(
    path = wsPath,
    headers: Record<string, string> = {},
    direct = false,
  ) {
    const base = direct
      ? 'ws://127.0.0.1:' + helper.port
      : clientOrigin.replace('http:', 'ws:')
    const client = new Socket(base + path, {
      headers: { origin: clientOrigin, ...headers },
      handshakeTimeout: 2500,
    })
    client.on('error', () => {})
    t.after(() => client.terminate())
    return client
  }
  const health = async () => {
    const result = await fetch(
      'http://127.0.0.1:' + helper.port + '/api/status',
      { headers: { origin: clientOrigin, 'x-potty-key': helper.clientKey! } },
    )
    assert.equal(await result.text(), 'Still authorized')
  }
  return {
    helper,
    link,
    lifetime,
    socket,
    state,
    frames,
    stops,
    health,
    plugin,
  }
}

function closed(ws: EventEmitter) {
  return new Promise<void>((resolve) => ws.once('close', () => resolve()))
}
async function deny(ws: InstanceType<typeof Socket>) {
  let accepted = false
  ws.on('open', () => {
    accepted = true
    ws.terminate()
  })
  await closed(ws)
  assert(!accepted)
}
const timed = { timeout: 8000 }
test(
  'Vite checks the exact origin, path and host. The helper also requires the private key.',
  timed,
  async (t) => {
    const { socket, stops, helper, health } = await lab(t)
    for (const path of [
      '/api/else',
      '/api/echo?token=leak',
      '/api/echo/',
      '/api/%65cho',
    ])
      await deny(socket(path))
    const invalid: Record<string, string>[] = [
      { origin: 'null' },
      { origin },
      { host: 'foreign.invalid' },
      { 'sec-websocket-protocol': 'other' },
      { 'sec-websocket-protocol': 'vite-hmr' },
      { 'sec-fetch-site': 'cross-site' },
    ]
    for (const headers of invalid) await deny(socket(wsPath, headers))
    await deny(socket(wsPath, {}, true))
    await deny(
      socket(wsPath, { origin, 'x-potty-key': helper.clientKey! }, true),
    )
    await deny(socket('/api/else', { 'x-potty-key': helper.clientKey! }, true))
    assert.equal(stops.length, 0)
    await health()
  },
)
test(
  'text and binary messages are ordered, only one unacknowledged message reaches the guest and reset revokes the active socket',
  timed,
  async (t) => {
    const { socket, stops, state, frames, lifetime, link, helper, health } =
      await lab(t)
    state.hold = true
    const client = socket()
    await once(client, 'open')
    await deny(socket())
    assert.equal(stops.length, 1)
    client.send('hello 🌏')
    client.send(Uint8Array.of(0, 255))
    await t.waitFor(() => assert.equal(frames.length, 1))
    assert.deepEqual(frames[0], { type: 'data', data: 'hello 🌏' })
    await health()
    assert.equal(frames.length, 1)
    state.channel!.postMessage({ type: 'ack' })
    await t.waitFor(() => assert.equal(frames.length, 2))
    assert.deepEqual(frames[1], {
      type: 'data',
      data: Uint8Array.of(0, 255).buffer,
    })
    state.channel!.postMessage({ type: 'ack' })
    for (const data of [
      'hello from guest',
      Uint8Array.of(1, 2).buffer,
      '🪵'.repeat(16384),
      '',
      new ArrayBuffer(0),
    ]) {
      const count = frames.length
      const received = once(client, 'message')
      state.channel!.postMessage({ type: 'data', data })
      const [bytes, binary] = await received
      assert.equal(binary, typeof data !== 'string')
      assert.deepEqual(
        bytes,
        Buffer.from(
          typeof data === 'string'
            ? new TextEncoder().encode(data)
            : new Uint8Array(data),
        ),
      )
      await t.waitFor(() =>
        assert.deepEqual(frames.slice(count), [{ type: 'ack' }]),
      )
    }
    const ended = closed(client)
    lifetime.abort()
    await Promise.all([link.closed, helper.closed, ended])
    assert(stops[0]!.aborted)
  },
)
test(
  'disconnect cancels an unacknowledged full-size write',
  timed,
  async (t) => {
    const { socket, state, frames, stops } = await lab(t)
    state.hold = true
    const client = socket()
    await once(client, 'open')
    const payload = new Uint8Array(65536).fill(7)
    client.send(payload)
    await t.waitFor(() => assert.equal(frames.length, 1))
    assert.deepEqual(frames[0], { type: 'data', data: payload.buffer })
    client.terminate()
    await t.waitFor(() => assert(stops[0]!.aborted), { timeout: 1000 })
  },
)

test('a late delivery racing guest refusal cannot interrupt HTTP or reopen the old channel', async () => {
  const lifetime = new AbortController()
  const sent: string[] = []
  const notice = pairedSocket(
    async (channel) => {
      channel.close()
      throw Error('refused')
    },
    async (path) => {
      sent.push(path)
      return new Response(null, { status: 204 })
    },
    lifetime.signal,
  )
  notice({ id: 1, ws: 'open' })
  await new Promise((resolve) => setImmediate(resolve))
  notice({ id: 1, ws: 'text', data: 'YQ==' })
  notice({ id: 1, ws: 'stop' })
  assert.throws(() => notice({ id: 1, ws: 'open' }))
  assert.deepEqual(sent, ['ws/1/error'])
  lifetime.abort()
})
test(
  'overflows, invalid guest frames and either endpoint closing do not revoke HTTP',
  timed,
  async (t) => {
    const { socket, state, stops, health, plugin } = await lab(t)
    for (const mode of [
      'oversized',
      'burst',
      'invalid',
      'too-large',
      'guest',
      'local',
      'vite',
    ]) {
      state.hold = true
      const client = socket()
      await once(client, 'open')
      const stop = stops.at(-1)!
      const ended = closed(client)
      if (mode === 'oversized') client.send('a'.repeat(65537))
      if (mode === 'burst') for (let i = 0; i < 50; i++) client.send('queued')
      if (mode === 'invalid') state.channel!.postMessage({ type: 'ack' })
      if (mode === 'too-large')
        state.channel!.postMessage({ type: 'data', data: 'x'.repeat(65537) })
      if (mode === 'guest')
        state.channel!.postMessage({
          type: 'close',
          code: 1000,
          reason: 'done',
        })
      if (mode === 'local') client.close()
      if (mode === 'vite') plugin.closeBundle()
      await ended
      await t.waitFor(() => assert(stop.aborted))
      await health()
    }
  },
)
test(
  'a closed frontend cannot finish a pending guest handshake, and expiry cancels an active socket',
  timed,
  async (t) => {
    const { socket, state, stops, link, helper } = await lab(t, 2)
    state.opening = true
    const first = socket()
    await t.waitFor(() => assert.equal(stops.length, 1))
    first.terminate()
    await t.waitFor(() => assert(stops[0]!.aborted))
    state.opening = false
    const second = socket()
    await once(second, 'open')
    await Promise.all([closed(second), link.closed, helper.closed])
    assert(stops[1]!.aborted)
  },
)
