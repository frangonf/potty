import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gateway, direct } from '../dist/runtime/packages/network/index.mjs'
import {
  postResponses,
  requestLimit,
} from '../dist/runtime/packages/network/fetch.mjs'

const origin = 'https://app.test',
  token = 'a'.repeat(43),
  body = new TextEncoder().encode('{}')
test('browser fetch pins a service, omits cookies and redirects and streams on demand', async () => {
  const route = gateway({ token })
  const stop = new AbortController()
  let pending
  const response = await postResponses(
    route,
    body,
    stop.signal,
    origin,
    async (url, init) => {
      assert.equal(url, origin + '/potty/v1/responses')
      assert.equal(init.method, 'POST')
      assert.equal(init.redirect, 'error')
      assert.equal(init.credentials, 'omit')
      assert.equal(init.mode, 'same-origin')
      assert.equal(init.headers.Authorization, 'Bearer ' + token)
      assert.equal(init.body, body)
      pending = init.signal
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(body)
          },
        }),
      )
    },
  )
  const reader = response.body.getReader()
  assert.deepEqual((await reader.read()).value, body)
  await reader.cancel()
  // Fetch handles disconnect when the signal fires.
  stop.abort()
  assert.equal(pending.aborted, true)
})
test('direct POST carries only fixed headers to a cooperating API', async () => {
  const endpoint = 'https://provider.test/v1/responses'
  const route = direct({ endpoint })
  let called = 0
  const send = (bytes) =>
    postResponses(route, bytes, undefined, origin, async (url, init) => {
      called++
      assert.equal(url, endpoint)
      assert.equal(init.mode, 'cors')
      assert.deepEqual(init.headers, {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
      })
      return new Response(null, { status: 429 })
    })
  await assert.rejects(send(new Uint8Array(requestLimit + 1)))
  await assert.rejects(send(new Uint8Array()))
  assert.equal((await send(body)).status, 429)
  assert.equal(called, 1)
})
