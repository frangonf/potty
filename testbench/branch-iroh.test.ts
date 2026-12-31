import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { serveBranch } from '../packaging/branch-server.mjs'
import { irohNetwork as network } from '../dist/runtime/packages/session/iroh.mjs'
import { peerHttp as connect } from '../dist/runtime/packages/session/app-iroh.mjs'

const irohNetwork =
  network as typeof import('../packages/session/src/iroh.ts').irohNetwork
const peerHttp =
  connect as typeof import('../packages/session/src/app-iroh.ts').peerHttp
const id = 'ab'.repeat(32)
const port = 3000

function receiver(reply: string, hold = Promise.resolve()) {
  let dials = 0
  let closes = 0
  let total = 0
  let expected = 0
  const uploads: Uint8Array[] = []
  const sent = Promise.withResolvers<void>()
  const link = irohNetwork(
    { mode: 'dial', port, relay: 'http://127.0.0.1:8080' },
    {
      id: () => 'cd'.repeat(32),
      pair() {},
      async accept() {
        throw Error('unexpected accept')
      },
      async close() {},
      async dial() {
        dials++
        let first = true
        return {
          async write(bytes) {
            assert.ok(bytes.length <= 65536, 'backpressure on large uploads')
            uploads.push(bytes)
            if (!total) {
              const head = Buffer.from(bytes).toString('latin1')
              const length = Number(
                /Content-Length: (\d+)/i.exec(head)?.[1] ?? 0,
              )
              expected = head.indexOf('\r\n\r\n') + 4 + length
            }
            total += bytes.length
            if (total >= expected) sent.resolve()
          },
          async read() {
            await sent.promise
            await hold
            if (first) {
              first = false
              return new TextEncoder().encode(reply)
            }
            return null
          },
          async end() {},
          close() {
            closes++
          },
        }
      },
    },
  )
  return {
    link,
    uploads,
    sent: sent.promise,
    status: () => ({ dials, closes }),
  }
}

test('the preview relay enforces pairing, one port, revocation and no retries', async () => {
  const { link, status } = receiver(
    'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok',
  )
  const ask = peerHttp(link.backend, port)
  await assert.rejects(ask('/api', {}))
  link.pair(id)
  await assert.rejects(peerHttp(link.backend, port + 1)('/api', {}))
  assert.equal(status().dials, 0)
  assert.equal(await (await ask('/api', {})).text(), 'ok')
  await link.close()
  await assert.rejects(ask('/api', {}))
  assert.deepEqual(status(), { dials: 1, closes: 1 })
})

test('the receiver streams large writes once and returns redirects to the preview', async () => {
  const { link, uploads, status } = receiver(
    'HTTP/1.1 302 Found\r\nLocation: /api/notes\r\nContent-Length: 0\r\n\r\n',
  )
  link.pair(id)
  const data = new Uint8Array(2 * 1024 * 1024 + 128).fill(42)
  const response = await peerHttp(link.backend, port)('/api/save?q=1', {
    method: 'POST',
    body: data,
  })
  assert.equal(response.status, 302)
  assert.equal(response.headers.get('location'), '/api/notes')
  await response.body?.cancel()
  const message = Buffer.concat(uploads)
  assert.match(
    message.toString('latin1', 0, 256),
    /^POST \/api\/save\?q=1 HTTP\/1.1\r\nHost: localhost:3000\r\n/,
  )
  assert.ok(message.subarray(message.indexOf('\r\n\r\n') + 4).equals(data))
  assert.equal(status().dials, 1)
  await link.close()
})

test('a short response fails without retrying a request', async () => {
  const { link, status } = receiver(
    'HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nshort',
  )
  link.pair(id)
  const ask = peerHttp(link.backend, port)
  await assert.rejects(async () =>
    (await ask('/api/notes', { method: 'POST' })).text(),
  )
  assert.equal(status().dials, 1)
  await link.close()
})

test('cancelling while waiting for headers closes the paired flow', async () => {
  const hold = Promise.withResolvers<void>()
  const { link, sent, status } = receiver(
    'HTTP/1.1 204 No Content\r\n\r\n',
    hold.promise,
  )
  link.pair(id)
  const request = new AbortController()
  const pending = peerHttp(link.backend, port)('/api', {
    signal: request.signal,
  })
  await sent
  request.abort()
  await assert.rejects(pending)
  assert.deepEqual(status(), { dials: 1, closes: 1 })
  hold.resolve()
  await link.close()
})

test('only the paired worker can contact its disposable relay', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'potty-pair-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const dir of ['host', 'preview']) {
    mkdirSync(join(root, dir))
    writeFileSync(
      join(root, dir, 'index.html'),
      '<meta name="potty-relay" content="" />',
    )
    writeFileSync(join(root, dir, 'branch-pair-worker.mjs'), 'export {}')
  }
  const url = 'http://127.0.0.1:8081'
  let selected,
    closed = 0
  const lab = await serveBranch(root, undefined, async (origin: string) => {
    selected = origin
    return {
      url,
      async close() {
        closed++
      },
    }
  })
  try {
    assert.equal(selected, lab.host)
    assert.match(await (await fetch(lab.host)).text(), /127\.0\.0\.1:8081/)
    for (const path of [
      lab.host,
      lab.preview,
      lab.preview + '/branch-pair-worker.mjs',
    ]) {
      const response = await fetch(path)
      assert.doesNotMatch(
        response.headers.get('content-security-policy')!,
        /8081/,
      )
      await response.body?.cancel()
    }
    const script = await fetch(lab.host + '/branch-pair-worker.mjs')
    assert.match(
      script.headers.get('content-security-policy')!,
      /connect-src 'self' http:\/\/127\.0\.0\.1:8081 ws:\/\/127\.0\.0\.1:8081;/,
    )
    await script.body?.cancel()
  } finally {
    await lab.close()
  }
  assert.equal(closed, 1)
  await assert.rejects(
    serveBranch(root, undefined, async () => ({
      url: 'https://other.invalid',
      async close() {
        closed++
      },
    })),
    /loopback relay/,
  )
  assert.equal(closed, 2)
})
