import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createAppServer } from '../packages/session/src/app.ts'
import { serviceRequest } from '../packages/session/src/preview.ts'
import { requestService } from '../packages/session/src/review-http.ts'

type Send = Parameters<typeof createAppServer>[0]
const address = 'http://localhost/api'

function fixture(t: TestContext, send: Send) {
  const { port1, port2 } = new MessageChannel()
  const generation = new AbortController()
  const app = createAppServer(send)
  app.serve(port1)
  t.after(() => {
    generation.abort()
    app.cancelAll()
    port1.close()
    port2.close()
  })
  return {
    port: port2,
    fetch: (signal?: AbortSignal) =>
      requestService(
        port2,
        serviceRequest(address, { signal }),
        generation.signal,
      ),
  }
}

const reasons = [null, '', false, 0, Error('Cancelled')]

test(
  'abort before headers propagates the exact reason and releases a late response',
  { timeout: 2000 },
  async (t) => {
    for (const reason of reasons) {
      const owner = new AbortController()
      const started = Promise.withResolvers<void>()
      const aborted = Promise.withResolvers<void>()
      const cancelled = Promise.withResolvers<void>()
      const reply = Promise.withResolvers<Response>()
      const { fetch } = fixture(t, async (_, { signal }) => {
        signal!.addEventListener('abort', () => aborted.resolve(), {
          once: true,
        })
        started.resolve()
        return reply.promise
      })
      const pending = fetch(owner.signal)
      await started.promise
      owner.abort(reason)
      await assert.rejects(pending, (error) => Object.is(error, reason))
      await aborted.promise
      reply.resolve(
        new Response(new ReadableStream({ cancel: () => cancelled.resolve() })),
      )
      await cancelled.promise
    }
  },
)

test(
  'abort during a stream errors an outstanding read and cancels the producer',
  { timeout: 2000 },
  async (t) => {
    for (const reason of reasons) {
      const owner = new AbortController()
      const waiting = Promise.withResolvers<void>()
      const cancelled = Promise.withResolvers<void>()
      const { fetch } = fixture(
        t,
        async () =>
          new Response(
            new ReadableStream(
              {
                start(c) {
                  c.enqueue(Uint8Array.of(7))
                },
                pull() {
                  waiting.resolve()
                },
                cancel() {
                  cancelled.resolve()
                },
              },
              { highWaterMark: 0 },
            ),
          ),
      )
      const reader = (await fetch(owner.signal)).body!.getReader()
      assert.deepEqual((await reader.read()).value, Uint8Array.of(7))
      const pending = reader.read()
      await waiting.promise
      owner.abort(reason)
      await assert.rejects(pending, (error) => Object.is(error, reason))
      await cancelled.promise
    }
  },
)

test(
  'a provider rejecting headers or a pull always sends a nonempty failure',
  { timeout: 2000 },
  async (t) => {
    const refused = Error('Connection refused')
    const failures = [
      null,
      undefined,
      'private text',
      false,
      0,
      Error(),
      { message: {} },
      Object.defineProperty(Error(), 'message', {
        get() {
          throw Error('Unreadable')
        },
      }),
      refused,
    ]
    for (const reason of failures) {
      const expected =
        reason === refused ? /Connection refused/ : /Application request failed/
      const headers = fixture(t, () => Promise.reject(reason))
      await assert.rejects(headers.fetch(), expected)
      const stream = fixture(
        t,
        async () =>
          new Response(
            new ReadableStream(
              {
                pull() {
                  return Promise.reject(reason)
                },
              },
              { highWaterMark: 0 },
            ),
          ),
      )
      await assert.rejects((await stream.fetch()).text(), expected)
    }
  },
)

test(
  'the legacy app wire retains the error shape and ordinary empty body EOF',
  { timeout: 2000 },
  async (t) => {
    let n = 0
    const { port } = fixture(t, async () => {
      if (n++ === 0) throw null
      return new Response(null, { status: 200 })
    })
    function call() {
      const { port1, port2 } = new MessageChannel()
      t.after(() => port1.close())
      port.postMessage({ method: 'GET', path: '/', headers: [], body: null }, [
        port2,
      ])
      return {
        pull: () => port1.postMessage('pull'),
        read: () =>
          new Promise((resolve) => {
            port1.onmessage = ({ data }) => resolve(data)
          }),
      }
    }
    assert.deepEqual(await call().read(), {
      error: 'Application request failed',
    })
    const ok = call()
    assert.deepEqual(await ok.read(), { status: 200, headers: [] })
    ok.pull()
    assert.deepEqual(await ok.read(), { done: true })
  },
)

test(
  'EOF before headers is never converted to an implicit HTTP 200',
  { timeout: 2000 },
  async (t) => {
    const generation = new AbortController()
    t.after(() => generation.abort())
    for (const value of [
      { done: true },
      { error: '' },
      { chunk: Uint8Array.of(1) },
    ]) {
      const port = {
        postMessage(_data: Record<string, unknown>, transfer: Transferable[]) {
          const reply = transfer[0] as MessagePort
          reply.postMessage(value)
          reply.close()
        },
      }
      await assert.rejects(
        requestService(port, serviceRequest(address), generation.signal),
        /Malformed service reply/,
      )
    }
  },
)
