import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { getEventListeners } from 'node:events'
import { serveWebSocket } from '../packages/session/src/review-ws.ts'

const decoder = new TextDecoder()
function unmask(bytes: Uint8Array) {
  assert.ok(bytes[1]! & 128)
  const offset =
    (bytes[1]! & 127) < 126 ? 2 : (bytes[1]! & 127) === 126 ? 4 : 10
  const payload = Uint8Array.from(
    bytes.subarray(offset + 4),
    (n, i) => n ^ bytes[offset + (i % 4)]!,
  )
  return [bytes[0]!, ...payload]
}

function peer(
  t: TestContext,
  {
    path = '/socket?a=1',
    protocols = ['echo'],
    bad = false,
    port = 5173,
    hold = false,
    slowClose = Promise.resolve(),
  } = {},
) {
  const { port1, port2 } = new MessageChannel()
  const controller = new AbortController()
  let calls = 0,
    closes = 0
  let socket!: ReadableStreamDefaultController<Uint8Array>
  const outgoing: number[][] = []
  const connected = Promise.withResolvers<void>()
  const opened = Promise.withResolvers<void>()
  const replies: unknown[] = []
  port2.onmessage = ({ data }) => replies.push(data)
  const vm = {
    async connect(selected: number) {
      calls++
      assert.equal(selected, 5173)
      if (hold) await connected.promise
      let handshake = true
      return {
        readable: new ReadableStream<Uint8Array>({
          start(controller) {
            socket = controller
          },
        }),
        writable: new WritableStream<Uint8Array>({
          write(bytes) {
            if (!handshake) {
              outgoing.push(unmask(bytes))
              return bytes[0] === 136 ? slowClose : undefined
            }
            handshake = false
            const request = decoder.decode(bytes)
            assert.ok(request.startsWith('GET /socket?a=1 HTTP/1.1\r\n'))
            assert.match(request, /\r\nHost: localhost:5173\r\n/)
            assert.match(request, /\r\nOrigin: http:\/\/localhost:5173\r\n/)
            assert.match(request, /Sec-WebSocket-Protocol: echo\r\n/)
            const nonce = request.match(/Sec-WebSocket-Key: (\S+)/)?.[1]
            assert.ok(nonce)
            const accept = hash(
              'sha1',
              nonce + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11',
              'base64',
            )
            const response = [
              'HTTP/1.1 101 Switching Protocols',
              'Connection: keep-alive, Upgrade',
              'Upgrade: WebSocket',
              'Sec-WebSocket-Accept: ' + (bad ? 'wrong' : accept),
              'Sec-WebSocket-Protocol: echo',
              '',
              '',
            ].join('\r\n')
            for (const b of new TextEncoder().encode(response))
              socket.enqueue(Uint8Array.of(b))
            opened.resolve()
          },
        }),
        async close() {
          closes++
          socket.close()
        },
      }
    },
  }
  t.after(() => {
    controller.abort()
    port2.close()
  })
  serveWebSocket(vm, port, path, protocols, port1, controller.signal)
  return {
    replies,
    outgoing,
    opened: opened.promise,
    resume: () => connected.resolve(),
    post: (data: unknown) => port2.postMessage(data),
    receive: (...bytes: number[]) => socket.enqueue(Uint8Array.from(bytes)),
    abort: () => controller.abort(),
    listeners: () => getEventListeners(controller.signal, 'abort').length,
    calls: () => calls,
    closes: () => closes,
    wait: async (n: number) =>
      t.waitFor(() => assert.ok(replies.length >= n), {
        interval: 5,
        timeout: 3000,
      }),
  }
}

test('invalid socket routes and offered protocols never reach a guest', async (t) => {
  for (const args of [
    { path: '//remote' },
    { path: 'http://outside/' },
    { path: '/a\r\nFoo: b' },
    { path: '/x#bad' },
    { protocols: ['a', 'a'] },
    { protocols: ['a b'] },
    { port: 22 },
  ]) {
    const p = peer(t, args)
    await p.wait(1)
    assert.deepEqual(p.replies, [{ type: 'error' }])
    assert.equal(p.calls(), 0)
  }
})
test('handshake mismatch fails closed and abort also closes late connections', async (t) => {
  const invalid = peer(t, { bad: true })
  await invalid.wait(1)
  assert.deepEqual(invalid.replies, [{ type: 'error' }])
  assert.equal(invalid.closes(), 1)
  const p = peer(t, { hold: true })
  p.abort()
  p.resume()
  await p.wait(1)
  assert.equal(p.closes(), 1)
  assert.equal(p.listeners(), 0)
})

test('fragmented text, interleaved ping and binary are ordered by app credits', async (t) => {
  const p = peer(t)
  await p.wait(1)
  assert.deepEqual(p.replies, [{ type: 'open', protocol: 'echo' }])
  p.receive(1, 2, 0xf0, 0x9f, 137, 1, 7, 128)
  p.receive(2, 0x98, 0x80, 130, 2, 0, 255)
  await p.wait(2)
  assert.deepEqual(p.replies[1], { type: 'data', data: '😀' })
  assert.deepEqual(p.outgoing, [[138, 7]])
  assert.equal(p.replies.length, 2)
  p.post({ type: 'ack' })
  await p.wait(3)
  assert.deepEqual(p.replies[2], {
    type: 'data',
    data: Uint8Array.of(0, 255).buffer,
  })
  p.post({ type: 'ack' })
  p.post({ type: 'data', data: 'hi' })
  await p.wait(4)
  assert.deepEqual(p.replies[3], { type: 'ack' })
  assert.deepEqual(p.outgoing[1], [129, 104, 105])
  p.post({ type: 'data', data: new Uint8Array(65536).fill(42).buffer })
  await p.wait(5)
  assert.equal(p.outgoing[2]?.length, 65537)
  assert.equal(p.outgoing[2]?.[0], 130)
  assert.equal(p.outgoing[2]?.at(-1), 42)
  p.receive(136, 4, 3, 232, 111, 107)
  await p.wait(6)
  assert.deepEqual(p.outgoing[3], [136, 3, 232, 111, 107])
  assert.deepEqual(p.replies[5], {
    type: 'close',
    code: 1000,
    reason: 'ok',
    wasClean: true,
  })
  assert.equal(p.closes(), 1)
  assert.equal(p.listeners(), 0)
})
test('the client closes with a masked frame and waits for the guest reply', async (t) => {
  const p = peer(t)
  await p.wait(1)
  p.post({ type: 'close', code: 3000, reason: 'bye' })
  await t.waitFor(() => assert.equal(p.outgoing.length, 1))
  assert.deepEqual(p.outgoing[0], [136, 11, 184, 98, 121, 101])
  p.receive(136, 2, 11, 184)
  await p.wait(2)
  assert.deepEqual(p.replies[1], {
    type: 'close',
    code: 3000,
    reason: '',
    wasClean: true,
  })
})
test('page messages that cross a guest close do not replace its code and reason', async (t) => {
  for (const crossing of [
    { type: 'close', code: 1000, reason: '' },
    { type: 'data', data: 'late' },
  ]) {
    const written = Promise.withResolvers<void>()
    const p = peer(t, { slowClose: written.promise })
    await p.wait(1)
    p.receive(136, 4, 15, 161, 110, 111)
    await t.waitFor(() => assert.equal(p.outgoing.length, 1))
    p.post(crossing)
    await new Promise((resolve) => setTimeout(resolve, 20))
    written.resolve()
    await p.wait(2)
    assert.deepEqual(p.replies[1], {
      type: 'close',
      code: 4001,
      reason: 'no',
      wasClean: true,
    })
    assert.equal(p.outgoing.length, 1)
  }
})
test('protocol violations, oversized messages and invalid UTF-8 never reach an app', async (t) => {
  for (const raw of [
    [129, 128],
    [193, 1, 97],
    [128, 0],
    [1, 1, 97, 129, 0],
    [9, 0],
    [129, 1, 255],
    [130, 127, 0, 0, 0, 0, 0, 16, 0, 1],
    [136, 1, 0],
    [136, 2, 3, 238],
  ]) {
    const p = peer(t)
    await p.wait(1)
    p.receive(...raw)
    await p.wait(2)
    assert.deepEqual(p.replies[1], { type: 'error' })
    assert.equal(p.closes(), 1)
  }
})
test('revocation interrupts a pending credit and discards queued messages', async (t) => {
  const p = peer(t)
  await p.wait(1)
  p.receive(129, 1, 65, 129, 1, 66)
  await p.wait(2)
  p.abort()
  p.post({ type: 'ack' })
  await p.wait(3)
  assert.deepEqual(p.replies.slice(1), [
    { type: 'data', data: 'A' },
    { type: 'error' },
  ])
  assert.equal(p.closes(), 1)
  assert.equal(p.listeners(), 0)
})
test('the worker enforces limits even if a page bypasses the shim', async (t) => {
  for (const data of [
    { type: 'data', data: new ArrayBuffer(1048577) },
    { type: 'data', data: 'é'.repeat(524289) },
    { type: 'close', code: 1005, reason: '' },
    { type: 'close', code: 3000, reason: 'x'.repeat(124) },
    { type: 'ack' },
    { type: 'abort' },
  ]) {
    const p = peer(t)
    await p.wait(1)
    p.post(data)
    await p.wait(2)
    assert.deepEqual(p.replies[1], { type: 'error' })
    assert.deepEqual(p.outgoing, [])
    assert.equal(p.closes(), 1)
  }
})
