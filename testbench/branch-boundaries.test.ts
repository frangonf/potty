import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { getEventListeners } from 'node:events'
import { test, type TestContext } from 'node:test'
import { connectPreview } from '../dist/runtime/apps/workspace/branch-tab.mjs'
import { verifiedBytes } from '../dist/runtime/packages/session/verified-bytes.mjs'

const site = 'https://preview.invalid'

function tabs(t: TestContext) {
  const parent = new EventTarget()
  const posted: MessagePort[][] = []
  const received: MessagePort[][] = []
  const close = t.mock.fn()
  const tab = {
    close,
    postMessage(data: string, origin: string, ports: MessagePort[]) {
      assert.equal(origin, site)
      assert.equal(data, 'potty-ports')
      posted.push(ports)
    },
  }
  const open = t.mock.fn((): typeof tab | null => tab)
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: Object.assign(parent, { open }),
  })
  t.after(() => {
    for (const ports of [...posted, ...received])
      for (const port of ports) port.close()
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  const controller = new AbortController()
  return {
    close,
    open,
    posted,
    received,
    stop: () => controller.abort(),
    pending: () => getEventListeners(controller.signal, 'abort').length,
    launch: () =>
      connectPreview(
        site,
        controller.signal,
        (requests: MessagePort, control: MessagePort) =>
          received.push([requests, control]),
      ),
    send(data = 'potty-ready', origin = site, source: object = tab) {
      parent.dispatchEvent(
        Object.assign(new Event('message'), { data, origin, source }),
      )
    },
  }
}

test('a stopped guest cannot open a preview, even if a launch callback is still queued', (t) => {
  const lab = tabs(t)
  lab.stop()
  assert.equal(lab.launch(), false)
  assert.equal(lab.open.mock.callCount(), 0)
})

test('blocked, busy or cancelled preview launches transfer no ports', (t) => {
  const lab = tabs(t)
  lab.open.mock.mockImplementationOnce(() => null)
  assert.equal(lab.launch(), false)
  assert.equal(lab.launch(), true)
  lab.send('potty-busy')
  lab.send()
  assert.equal(lab.launch(), true)
  lab.stop()
  // The host can keep this signal for the guest's entire lifetime. It
  // must not retain a closed tab once the handshake has been cancelled.
  assert.equal(lab.pending(), 0)
  lab.send()
  assert.equal(lab.close.mock.callCount(), 1)
  assert.deepEqual(lab.received, [])
  assert.equal(lab.posted.length, 0)
})

test(
  'only the newly opened tab on the intended origin receives two separate channels once',
  { timeout: 3000 },
  async (t) => {
    const lab = tabs(t)
    assert.equal(lab.launch(), true)
    assert.deepEqual(lab.open.mock.calls[0]?.arguments, [
      site + '/__potty/',
      '_blank',
    ])
    for (const status of ['potty-ready', 'potty-busy']) {
      lab.send(status, site, {})
      lab.send(status, site + '.other.invalid')
    }
    lab.send('unrecognized')
    assert.equal(lab.posted.length, 0)
    lab.send()
    lab.send()
    lab.stop()
    assert.equal(lab.close.mock.callCount(), 0)
    assert.equal(lab.posted.length, 1)
    assert.equal(lab.received.length, 1)
    const [outside, inside] = [lab.posted[0]!, lab.received[0]!]
    assert.equal(outside.length, 2)
    assert.equal(inside.length, 2)
    const seen = inside.map(
      (port) =>
        new Promise((resolve) => {
          port.onmessage = (event) => resolve(event.data)
        }),
    )
    outside[1]!.postMessage('control')
    outside[0]!.postMessage('request')
    assert.deepEqual(await Promise.all(seen), ['request', 'control'])
  },
)

test('the ordinary and paired workers accept only the selected guest bytes without credentials or redirects', async (t) => {
  const url = site + '/fixture'
  const bytes = Uint8Array.of(0, 0x80, 0xff, 13, 10)
  const expected = hash('sha256', bytes)
  let response = new Response(bytes)
  const request = t.mock.method(globalThis, 'fetch', async () => response)
  assert.deepEqual(await verifiedBytes(url, expected), bytes)
  assert.deepEqual(request.mock.calls[0]?.arguments, [
    url,
    { mode: 'same-origin', credentials: 'omit', redirect: 'error' },
  ])
  response = new Response(bytes, { status: 404 })
  await assert.rejects(verifiedBytes(url, expected), /Missing guest image/)
  assert.equal(response.bodyUsed, false)
  response = new Response(bytes.slice(0, -1))
  await assert.rejects(verifiedBytes(url, expected), /digest mismatch/)
  response = new Response(new Uint8Array())
  await assert.rejects(verifiedBytes(url, expected), /digest mismatch/)
  request.mock.mockImplementationOnce(async () => {
    throw Error('fetch failed')
  })
  await assert.rejects(verifiedBytes(url, expected), /fetch failed/)
  assert.equal(request.mock.callCount(), 5)
})
test('bounded guest assets enforce size independently of headers and grow only for received data', async (t) => {
  const url = site + '/framebuffer'
  const first = Uint8Array.of(42)
  let response = new Response(first)
  const request = t.mock.method(globalThis, 'fetch', async () => response)
  const expected = hash('sha256', first)
  const max = 64 * 1024 * 1024
  for (const limit of [0, -1, 1.5, NaN, Infinity, max + 1]) {
    await assert.rejects(
      verifiedBytes(url, expected, { limit }),
      /Invalid guest asset limit/,
    )
    assert.equal(response.bodyUsed, false)
  }
  response = new Response(null)
  await assert.rejects(
    verifiedBytes(url, expected, { limit: 1 }),
    /Invalid guest asset limit/,
  )
  for (const limit of [1, max]) {
    response = new Response(first)
    const result = await verifiedBytes(url, expected, { limit })
    assert.deepEqual(result, first)
    assert.ok(result.buffer.byteLength <= Math.min(limit, 65536))
  }
  const bytes = new Uint8Array(180000)
  bytes.set(first)
  bytes.fill(99, 1000, 65536)
  bytes.fill(255, 65536)
  response = new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(bytes.slice(0, 65536))
        c.enqueue(bytes.slice(65536))
        c.close()
      },
    }),
  )
  const owner = new AbortController()
  const options = { limit: bytes.length, signal: owner.signal }
  const large = await verifiedBytes(url, hash('sha256', bytes), options)
  assert.deepEqual(large, bytes)
  assert.equal(large.buffer.byteLength, bytes.length)
  assert.deepEqual(request.mock.calls.at(-1)?.arguments, [
    url,
    {
      mode: 'same-origin',
      credentials: 'omit',
      redirect: 'error',
      signal: owner.signal,
    },
  ])
  let cancelled = false
  response = new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(bytes)
        c.enqueue(first)
      },
      cancel() {
        cancelled = true
      },
    }),
    { headers: { 'Content-Length': '1' } },
  )
  await assert.rejects(
    verifiedBytes(url, expected, options),
    /Guest asset exceeds size limit/,
  )
  assert.ok(cancelled)
  response = new Response(first)
  const pending = verifiedBytes(url, expected, options)
  owner.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  const count = request.mock.callCount()
  await assert.rejects(verifiedBytes(url, expected, options), {
    name: 'AbortError',
  })
  assert.equal(request.mock.callCount(), count)
})
