import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as turn } from 'node:timers/promises'
import { getEventListeners } from 'node:events'
import type { NetConnectionEvents } from 'unkernel/web'
import { irohNetwork as network } from '../dist/runtime/packages/session/iroh.mjs'
import {
  peerHttp as connect,
  peerConnector as connector,
} from '../dist/runtime/packages/session/app-iroh.mjs'

const irohNetwork =
  network as typeof import('../packages/session/src/iroh.ts').irohNetwork
const peerHttp =
  connect as typeof import('../packages/session/src/app-iroh.ts').peerHttp
const peerConnector =
  connector as typeof import('../packages/session/src/app-iroh.ts').peerConnector
const id = 'ab'.repeat(32)
const port = 3000

// No real I/O: only the fake peer can hold a promise across event turns.
// A missing drain or close must fail the test, not wait for a runner timeout.
function flow(name: string, run: () => Promise<void>) {
  test(name, async () => {
    const deadline = async () => {
      for (let i = 0; i < 6; i++) await turn()
      assert.fail('Peer flow did not settle')
    }
    await Promise.race([run(), deadline()])
  })
}

// A single in-process TCP dial. The test owns delivery, EOF and every drain.
function transport(addresses = ['198.18.0.1']) {
  const started = Promise.withResolvers<NetConnectionEvents>()
  const writes: Uint8Array[] = []
  const state = { dials: 0, destroys: 0, ended: false, paused: false }
  let buffered = 0
  const dial = peerConnector(
    {
      async lookup(name) {
        assert.equal(name, 'peer.potty.test')
        return addresses
      },
      connect(address, events) {
        assert.deepEqual(address, { host: '198.18.0.1', port })
        state.dials++
        started.resolve(events)
        return {
          write(bytes) {
            assert.equal(buffered, 0, 'write before drain')
            buffered = bytes.length
            writes.push(bytes.slice())
          },
          get buffered() {
            return buffered
          },
          pause() {
            state.paused = true
          },
          resume() {
            state.paused = false
          },
          end() {
            state.ended = true
          },
          destroy() {
            state.destroys++
          },
        }
      },
    },
    port,
  )
  return {
    dial,
    writes,
    state,
    started: started.promise,
    async open(signal?: AbortSignal) {
      const pending = dial(port, { signal })
      const events = await started.promise
      events.onConnect()
      return {
        ...(await pending),
        events,
        drain() {
          buffered = 0
          events.onDrain()
        },
      }
    },
  }
}

flow(
  'a wrong port, empty lookup or cancellation during lookup cannot dial',
  async () => {
    const peer = transport()
    await assert.rejects(peer.dial(port + 1, {}), /Wrong preview port/)
    const missing = transport([])
    await assert.rejects(missing.dial(port, {}), /Preview peer unavailable/)
    const controller = new AbortController()
    const pending = peer.dial(port, { signal: controller.signal })
    controller.abort()
    await assert.rejects(pending, { name: 'AbortError' })
    assert.equal(peer.state.dials + missing.state.dials, 0)
  },
)

flow('dial failures propagate and abort releases a pending dial', async () => {
  const failed = transport()
  const opening = failed.dial(port, {})
  const refusal = Error('Peer refused the connection')
  ;(await failed.started).onClose(refusal)
  await assert.rejects(opening, (error) => error === refusal)
  const peer = transport()
  const controller = new AbortController()
  const pending = peer.dial(port, { signal: controller.signal })
  await peer.started
  controller.abort()
  await assert.rejects(pending, /Preview connection closed/)
  assert.equal(peer.state.destroys, 1)
})

flow(
  'a full upload chunk must drain before the next write or FIN',
  async () => {
    const { open, state, writes } = transport()
    const { writable, readable, events, drain } = await open()
    const writer = writable.getWriter()
    const body = new Uint8Array(2 * 65536).fill(42)
    body.fill(13, 65536)
    const written = writer.write(body)
    const ended = writer.close()
    for (let n = 1; n <= 2; n++) {
      await turn()
      assert.equal(writes.length, n)
      assert.equal(state.ended, false)
      drain()
    }
    await Promise.all([written, ended])
    assert.equal(state.ended, true)
    assert.equal(writes.length, 2)
    assert.ok(Buffer.concat(writes).equals(body))
    // Closing the write side must still allow the peer's reply.
    const reader = readable.getReader()
    const first = reader.read()
    events.onData(Uint8Array.of(1))
    assert.equal(state.paused, false)
    assert.deepEqual((await first).value, Uint8Array.of(1))
    events.onData(Uint8Array.of(2))
    assert.equal(state.paused, true)
    assert.deepEqual((await reader.read()).value, Uint8Array.of(2))
    assert.equal(state.paused, false)
    events.onEnd()
    assert.equal((await reader.read()).done, true)
    events.onClose(null)
  },
)

flow(
  'transport failure rejects both a blocked write and read and releases its signal',
  async () => {
    const controller = new AbortController()
    const { open, state, writes } = transport()
    const { readable, writable, events } = await open(controller.signal)
    const reading = readable.getReader().read()
    const writing = writable.getWriter().write(new Uint8Array(100000))
    await turn()
    assert.equal(writes.length, 1)
    const lost = Error('Peer disconnected')
    events.onClose(lost)
    for (const pending of [reading, writing])
      await assert.rejects(pending, (error) => error === lost)
    assert.equal(writes.length, 1)
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
    assert.equal(state.destroys, 1)
  },
)

flow(
  'abort between drained chunks prevents later writes and destroys only once',
  async () => {
    const controller = new AbortController()
    const { open, state, writes } = transport()
    const { writable, readable, drain } = await open(controller.signal)
    const writing = writable.getWriter().write(new Uint8Array(65537))
    await turn()
    assert.equal(writes.length, 1)
    drain()
    controller.abort()
    await assert.rejects(writing, /Preview connection closed/)
    await assert.rejects(
      readable.getReader().read(),
      /Preview connection closed/,
    )
    assert.equal(writes.length, 1)
    assert.equal(state.destroys, 1)
  },
)

flow('cancelling both halves of a connection destroys it once', async () => {
  const { open, state } = transport()
  const { readable, writable } = await open()
  await readable.cancel()
  await writable.abort()
  assert.equal(state.destroys, 1)
})

function linkWith(dial: Parameters<typeof irohNetwork>[1]['dial']) {
  return irohNetwork(
    { mode: 'dial', port, relay: 'http://127.0.0.1:8080' },
    {
      id: () => 'cd'.repeat(32),
      dial,
      pair() {},
      async accept() {
        throw Error('unexpected accept')
      },
      async close() {},
    },
  )
}

flow(
  'a 413 and EOF interrupt only the rejected upload before its next drain',
  async () => {
    const started = Promise.withResolvers<void>()
    const blocked = Promise.withResolvers<void>()
    const drain = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const closed: number[] = []
    let dials = 0,
      uploaded = 0
    const link = linkWith(async () => {
      const n = ++dials
      let eof = false
      return {
        async write(bytes) {
          if (n === 1) return started.resolve()
          uploaded += bytes.length
          if (uploaded >= 65536) {
            blocked.resolve()
            await drain.promise
          }
        },
        async read() {
          if (eof) return null
          eof = true
          await (n === 1 ? finish : blocked).promise
          return new TextEncoder().encode(
            n === 1
              ? 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok'
              : 'HTTP/1.1 413 Too Large\r\nContent-Length: 0\r\n\r\n',
          )
        },
        async end() {},
        close() {
          closed.push(n)
        },
      }
    })
    link.pair(id)
    const ask = peerHttp(link.backend, port)
    const sibling = ask('/api/notes', {})
    await started.promise
    const body = new Uint8Array(1024 * 1024)
    const response = await ask('/api/save', { method: 'POST', body })
    assert.equal(response.status, 413)
    assert.equal(await response.text(), '')
    await turn()
    assert.deepEqual(closed, [2])
    const sent = uploaded
    assert.ok(sent < body.length)
    drain.resolve()
    await turn()
    assert.equal(uploaded, sent, 'late completion restarted a rejected upload')
    finish.resolve()
    assert.equal(await (await sibling).text(), 'ok')
    await link.close()
    assert.deepEqual(closed, [2, 1])
  },
)

function receiver(...reply: (string | Promise<string>)[]) {
  let dials = 0
  let closes = 0
  let total = 0
  let expected = 0
  const uploads: Uint8Array[] = []
  const sent = Promise.withResolvers<void>()
  const link = linkWith(async () => {
    dials++
    const parts = [...reply]
    return {
      async write(bytes) {
        assert.ok(
          bytes.length > 0 && bytes.length <= 65536,
          'invalid upload chunk',
        )
        uploads.push(bytes)
        if (!total) {
          const head = Buffer.from(bytes).toString('latin1')
          const length = Number(/Content-Length: (\d+)/i.exec(head)?.[1] ?? 0)
          expected = head.indexOf('\r\n\r\n') + 4 + length
        }
        total += bytes.length
        if (total >= expected) sent.resolve()
      },
      async read() {
        await sent.promise
        const part = await parts.shift()
        return part === undefined ? null : new TextEncoder().encode(part)
      },
      async end() {},
      close() {
        closes++
      },
    }
  })
  return {
    link,
    uploads,
    sent: sent.promise,
    status: () => ({ dials, closes }),
  }
}

flow(
  'the preview relay enforces pairing, one port, revocation and no retries',
  async () => {
    const { link, status } = receiver(
      'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok',
    )
    const ask = peerHttp(link.backend, port)
    await assert.rejects(ask('/api', {}))
    link.pair(id)
    for (const path of ['', 'api', 'https://other.invalid/'])
      await assert.rejects(ask(path, {}), /Invalid preview path/)
    await assert.rejects(peerHttp(link.backend, port + 1)('/api', {}))
    assert.equal(status().dials, 0)
    assert.equal(await (await ask('/api', {})).text(), 'ok')
    await link.close()
    await assert.rejects(ask('/api', {}))
    assert.deepEqual(status(), { dials: 1, closes: 1 })
  },
)

flow(
  'the receiver streams large writes once and returns redirects to the preview',
  async () => {
    const { link, uploads, status } = receiver(
      'HTTP/1.1 302 Found\r\nLocation: /api/notes\r\nContent-Length: 0\r\n\r\n',
    )
    link.pair(id)
    const data = new Uint8Array(2 * 1024 * 1024 + 128).fill(42)
    const response = await peerHttp(link.backend, port)('/api/save?q=1', {
      method: 'POST',
      body: data,
      headers: { Host: 'other.invalid', 'x-demo': 'expected' },
    })
    assert.equal(response.status, 302)
    assert.equal(response.headers.get('location'), '/api/notes')
    await response.body?.cancel()
    const message = Buffer.concat(uploads)
    assert.match(
      message.toString('latin1', 0, 256),
      /^POST \/api\/save\?q=1 HTTP\/1.1\r\nHost: localhost:3000\r\n/,
    )
    const head = message.toString('latin1', 0, message.indexOf('\r\n\r\n'))
    assert.match(head, /x-demo: expected/i)
    assert.doesNotMatch(head, /other\.invalid/)
    assert.ok(message.subarray(message.indexOf('\r\n\r\n') + 4).equals(data))
    assert.equal(status().dials, 1)
    await link.close()
  },
)

flow('a short response fails without retrying a request', async () => {
  const { link, status } = receiver(
    'HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nshort',
  )
  link.pair(id)
  const ask = peerHttp(link.backend, port)
  const response = await ask('/api/notes', { method: 'POST' })
  await assert.rejects(response.text(), /closed before the end/)
  assert.equal(status().dials, 1)
  await link.close()
})

flow(
  'cancelling while waiting for headers closes the paired flow',
  async () => {
    const hold = Promise.withResolvers<string>()
    const { link, sent, status } = receiver(hold.promise)
    link.pair(id)
    const request = new AbortController()
    const pending = peerHttp(link.backend, port)('/api', {
      signal: request.signal,
    })
    await sent
    request.abort()
    await assert.rejects(pending, { name: 'AbortError' })
    assert.deepEqual(status(), { dials: 1, closes: 1 })
    hold.resolve('HTTP/1.1 204 No Content\r\n\r\n')
    await link.close()
  },
)

flow(
  'cancelling a streaming body drops a late peer read and closes once',
  async () => {
    const late = Promise.withResolvers<string>()
    const { link, status } = receiver(
      'HTTP/1.1 200 OK\r\nContent-Length: 8\r\n\r\nfirst',
      late.promise,
    )
    link.pair(id)
    const response = await peerHttp(link.backend, port)('/api/ticks', {})
    const reader = response.body!.getReader()
    const first = await reader.read()
    assert.equal(new TextDecoder().decode(first.value), 'first')
    const next = reader.read()
    await reader.cancel()
    assert.equal((await next).done, true)
    assert.deepEqual(status(), { dials: 1, closes: 1 })
    late.resolve('end')
    await turn()
    assert.equal((await reader.read()).done, true)
    await link.close()
    assert.deepEqual(status(), { dials: 1, closes: 1 })
  },
)
