import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Environment } from '../packages/session/src/environment.ts'

// Firefox has no Request.body. Remove it before the SDK loads. The test
// runner gives this file its own process.
Reflect.deleteProperty(Request.prototype, 'body')
const { createComposition } =
  await import('../packages/session/src/composition.ts')
const { startConnection } = await import('../apps/cli/src/connect.ts')
const { pairService } = await import('../packages/network/src/connect.ts')
const { frame, publishResponse } =
  await import('../packages/session/src/peer-http.ts')
const { requestBody, uploadBytes } =
  await import('../packages/session/src/review-http.ts')
const { grantService } = await import('../packages/session/src/review-route.ts')
const { serviceRequest } = await import('../packages/session/src/preview.ts')

// Every guest reads an upload through this boundary.
async function guest(request: Request) {
  const { signal } = new AbortController()
  const bytes = await uploadBytes(requestBody(request), signal)
  return new Response(request.method + ' ' + new TextDecoder().decode(bytes!))
}

test('a composed write keeps its body without Request.body', async (t) => {
  assert.equal(new Request('http://localhost/').body, undefined)
  const ids = { front: 'a'.repeat(64), back: 'b'.repeat(64) }
  let route: ReturnType<typeof grantService> | undefined
  const node = (sha256: string) =>
    ({
      sha256,
      state: 'ready',
      signal: new AbortController().signal,
      services: () => ['api'],
      fetchGuest: guest,
      connect(...[, serve, settings]: Parameters<Environment['connect']>) {
        route = grantService(serve, settings, () => {})
        return route.access
      },
    }) as unknown as Environment
  const group = createComposition(
    {
      version: 1,
      reviews: { front: { sha256: ids.front }, back: { sha256: ids.back } },
      links: {
        data: {
          from: { review: 'front', service: 'api' },
          to: { review: 'back', service: 'api' },
        },
      },
    },
    { reviews: { front: node(ids.front), back: node(ids.back) } },
  )
  t.after(() => group.dispose())
  await group.start()
  await group.connect('data', {
    methods: ['POST'],
    expiresAt: Date.now() + 60000,
  })
  const url = 'http://localhost/api/notes'
  const saved = await route!.fetch(
    serviceRequest(url, { method: 'POST', body: 'note' }),
  )
  assert.equal(await saved.text(), 'POST note')
  // An opaque upload must fail. It must not reach the service empty.
  await assert.rejects(
    route!.fetch(new Request(url, { method: 'POST', body: 'note' })),
    /Use serviceRequest for writes/,
  )
})

test('a shared application receives writes without Request.body', async () => {
  const text = (value: string) => frame(new TextEncoder().encode(value))
  const input = [
    text(
      JSON.stringify({
        version: 1,
        path: '/api/notes',
        method: 'POST',
        type: 'text/plain',
        size: 4,
      }),
    ),
    text('note'),
    frame(Uint8Array.of(1)),
    frame(Uint8Array.of(1)),
  ]
  const sent: Uint8Array[] = []
  await publishResponse(
    {
      read: async () => input.shift() ?? new Promise(() => {}),
      write: async (bytes) => void sent.push(bytes),
      end: async () => {},
    },
    new AbortController(),
    'interactive',
    guest,
  )
  assert.deepEqual(sent[1], text('POST note'))
})

test('a local frontend writes to a guest without Request.body', async (t) => {
  const origin = 'http://127.0.0.1:50001'
  const clientOrigin = 'http://localhost:5173'
  const helper = await startConnection({
    mode: 'connect',
    origin,
    clientOrigin,
    port: 0,
  })
  t.after(helper.close)
  const request = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    if (!headers.has('origin')) headers.set('origin', origin)
    return request(url, { ...init, headers })
  })
  const link = await pairService(helper.code, { serve: guest })
  t.after(link.close)
  const saved = await fetch('http://127.0.0.1:' + helper.port + '/notes', {
    method: 'POST',
    headers: { origin: clientOrigin, 'x-potty-key': helper.clientKey! },
    body: 'note',
  })
  assert.equal(saved.status, 200)
  assert.equal(await saved.text(), 'POST note')
})
