import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAX_BODY, MAX_ACTIVE } from '../packages/session/src/app-limits.ts'
import { serviceRequest } from '../packages/session/src/preview.ts'
import { requestBody } from '../packages/session/src/review-http.ts'
import { uploadBlob } from '../packages/session/src/preview-upload-request.ts'
import {
  binding,
  ticketHeader,
  uploadQueue,
} from '../packages/session/src/preview-upload.ts'

const path = 'http://localhost/api/notes?mode=1'
test('Bounded Firefox conversion retains the empty/absent distinction', async () => {
  assert.equal(uploadBlob(undefined), null)
  assert.equal(uploadBlob(null), null)
  assert.equal(uploadBlob('')?.size, 0)
  assert.deepEqual(
    [
      ...(await uploadBlob(
        new Uint8Array([9, 0, 1, 2]).subarray(1, 3),
      )!.bytes()),
    ],
    [0, 1],
  )
  assert.equal(await uploadBlob('café 🍎')!.text(), 'café 🍎')
  assert.equal(uploadBlob('é'.repeat(MAX_BODY / 2))!.size, MAX_BODY)
  assert.throws(() => uploadBlob('é'.repeat(MAX_BODY / 2 + 1)), /8 MiB/)
  assert.throws(() => uploadBlob(new ArrayBuffer(MAX_BODY + 1)), /8 MiB/)
  assert.throws(() => uploadBlob(new FormData()), /Unsupported/)
})

test('Native requests stay native and opaque uploads fail closed', async () => {
  const native = serviceRequest(path, { method: 'POST', body: 'abc' })
  assert.equal(Object.getPrototypeOf(native), Request.prototype)
  assert.equal(await native.text(), 'abc')
  assert.throws(() => requestBody(native), /consumed/)
  assert.throws(() => serviceRequest('https://outside.invalid/'), /localhost/)
  const hidden = new Request(path, { method: 'POST', body: 'hidden' })
  Object.defineProperty(hidden, 'body', { value: undefined })
  assert.throws(() => requestBody(hidden), /serviceRequest/)
})

test('A handoff is one use, bound to the exact client, URL, method and lifetime', async () => {
  let now = 0
  const queue = uploadQueue(() => now)
  const ticket = await binding(new Request(path, { method: 'POST' }))
  function offer(client = 'a', body: unknown = new Blob(['abc'])) {
    const { port1, port2 } = new MessageChannel()
    const result = Promise.withResolvers<string | null>()
    port1.onmessage = ({ data }) => result.resolve(data)
    const done = queue.offer(client, { ticket, body }, port2)
    return { done, port1, token: result.promise }
  }
  async function send(client = 'a', body?: unknown) {
    const value = offer(client, body)
    const token = await value.token
    assert(token)
    return {
      ...value,
      request: (url = path, method = 'POST') =>
        new Request(url, { method, headers: { [ticketHeader]: token } }),
    }
  }
  const first = await send()
  await assert.rejects(queue.take(first.request(), 'b'))
  const claims = await Promise.allSettled([
    queue.take(first.request(), 'a'),
    queue.take(first.request(), 'a'),
  ])
  assert.equal(claims.filter((x) => x.status === 'fulfilled').length, 1)
  await first.done
  const wrongPath = await send()
  await assert.rejects(queue.take(wrongPath.request(path + 'x'), 'a'))
  await assert.rejects(queue.take(wrongPath.request(), 'a'))
  const wrongMethod = await send()
  await assert.rejects(queue.take(wrongMethod.request(path, 'DELETE'), 'a'))
  const stale = await send()
  now += 60001
  await assert.rejects(queue.take(stale.request(), 'a'))
  const cancelled = await send()
  cancelled.port1.postMessage('cancel')
  await cancelled.done
  await assert.rejects(queue.take(cancelled.request(), 'a'))
  const leave = await send()
  queue.clear('a')
  await leave.done
  await assert.rejects(queue.take(leave.request(), 'a'))
  const empty = await send('a', new Blob([]))
  assert.equal((await queue.take(empty.request(), 'a'))?.size, 0)
  const absent = await send('a', null)
  assert.equal(await queue.take(absent.request(), 'a'), null)
  await assert.rejects(queue.take(new Request(path, { method: 'POST' }), 'a'))
  assert.equal(await queue.take(new Request(path), 'a'), null)
  try {
    assert.equal(await offer('a', {}).token, null)
    assert.equal(
      await offer('a', new Blob([new Uint8Array(MAX_BODY + 1)])).token,
      null,
    )
    for (let i = 0; i < 4; i++) await send()
    assert.equal(await offer().token, null)
    queue.clear()
    const full = new Blob([new Uint8Array(MAX_BODY)])
    for (let i = 0; i < 4; i++) await send(String(i), full)
    assert.equal(await offer('x').token, null)
    queue.clear()
    for (let i = 0; i < MAX_ACTIVE; i++) await send(String(i), null)
    assert.equal(await offer('x', null).token, null)
  } finally {
    queue.clear()
  }
})
