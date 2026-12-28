import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import {
  isBackend,
  previewHeaders,
  PREVIEW_CSP,
} from '../apps/workspace/src/branch-http.ts'
import { readManifest, staticFiles } from '../packaging/branch.mjs'
import { serveApp as serve } from '../dist/runtime/packages/session/app.mjs'
import { guestOptions as options } from '../dist/runtime/packages/session/options.mjs'
import type { GuestOptions } from '../packages/session/src/guest.ts'

const serveApp =
  serve as typeof import('../packages/session/src/app.ts').serveApp
const guestOptions =
  options as typeof import('../packages/session/src/options.ts').guestOptions

type Send = Parameters<typeof serveApp>[1]
type Reply = {
  status?: number
  headers?: [string, string][]
  chunk?: Uint8Array
  done?: true
  error?: string
}
const get = { path: '/api', method: 'GET', headers: [], body: null }

function bridge(t: TestContext, send: Send, idle?: number) {
  const { port1, port2 } = new MessageChannel()
  serveApp(port1, send, idle)
  t.after(() => port2.close())
  return (request: unknown) => {
    const { port1: reply, port2: remote } = new MessageChannel()
    const replies: Reply[] = []
    const waiting: ((reply: Reply) => void)[] = []
    reply.onmessage = ({ data }) => {
      const next = waiting.shift()
      if (next) next(data)
      else replies.push(data)
    }
    t.after(() => reply.close())
    port2.postMessage(request, [remote])
    return {
      say: (message: string) => reply.postMessage(message),
      next: () =>
        new Promise<Reply>((resolve) => {
          const ready = replies.shift()
          if (ready) resolve(ready)
          else waiting.push(resolve)
        }),
    }
  }
}

test('an app bundle needs a digest, an argv and an unprivileged port offline', () => {
  const origin = 'https://potty.test'
  const app = {
    url: '/app.tar.gz',
    sha256: 'ab'.repeat(32),
    argv: ['/usr/local/bin/node', 'server.mjs'],
    port: 3000,
  }
  const parse = (value: unknown, extra: GuestOptions = {}) =>
    guestOptions({ ...extra, app: value as GuestOptions['app'] }, origin).app
  assert.equal(parse(undefined), undefined)
  assert.deepEqual(parse({ ...app, host: 'evil.test' }), {
    ...app,
    url: origin + '/app.tar.gz',
  })
  for (const change of [
    { url: 'https://evil.test/app.tar.gz' },
    { sha256: 'ab' },
    { argv: [] },
    { argv: ['node'] },
    { port: 80 },
    { port: 65536 },
    { port: '3000' },
  ])
    assert.throws(() => parse({ ...app, ...change }), JSON.stringify(change))
  for (const extra of [
    { internet: { hosts: ['example.org'] } },
    { iroh: { mode: 'dial', relay: 'https://relay.test', port: 1 } },
    { workFiles: [] },
  ] satisfies GuestOptions[])
    assert.throws(() => parse(app, extra), /offline/)
})

test('a response streams one chunk per pull and keeps its status', async (t) => {
  let produced = 0
  const call = bridge(t, async (path, init) => {
    assert.equal(path, '/api')
    assert.equal(init.method, 'GET')
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (++produced > 3) return controller.close()
          // A view into a larger buffer must not expose the rest of it.
          controller.enqueue(new Uint8Array([9, produced, 9]).subarray(1, 2))
        },
      },
      { highWaterMark: 0 },
    )
    return new Response(body, { status: 201, headers: { 'X-App': 'yes' } })
  })
  const request = call(get)
  const head = await request.next()
  assert.equal(head.status, 201)
  assert.deepEqual(head.headers, [['x-app', 'yes']])
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(produced, 0, 'nothing is read before the first pull')
  for (const value of [1, 2, 3]) {
    request.say('pull')
    const { chunk } = await request.next()
    assert.deepEqual([...chunk!], [value])
    assert.equal(chunk!.buffer.byteLength, 1)
  }
  request.say('pull')
  assert.deepEqual(await request.next(), { done: true })
})

test('cancelled, abandoned and failed requests release the guest', async (t) => {
  const aborted: string[] = []
  const quiet: Send = async (path, init) => {
    init.signal!.addEventListener('abort', () => aborted.push(path))
    return new Response(new ReadableStream({}))
  }
  const call = bridge(t, quiet, 50)
  const cancelled = call({ ...get, path: '/cancelled' })
  await cancelled.next()
  cancelled.say('cancel')
  // No pull and no cancel, like a service worker that the browser stopped.
  await call({ ...get, path: '/abandoned' }).next()
  await new Promise((resolve) => setTimeout(resolve, 150))
  assert.deepEqual(aborted.sort(), ['/abandoned', '/cancelled'])

  const failing = bridge(t, async () => {
    throw Error('Connection refused')
  })
  assert.deepEqual(await failing(get).next(), { error: 'Connection refused' })
})

test('sixteen requests reach the guest at once and the rest wait', async (t) => {
  const open: (() => void)[] = []
  const call = bridge(t, async () => {
    await new Promise<void>((resolve) => open.push(resolve))
    return new Response(null, { status: 204 })
  })
  const requests = Array.from({ length: 20 }, () => call(get))
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(open.length, 16)
  for (const release of open.splice(0)) release()
  for (const request of requests.slice(0, 16)) {
    assert.equal((await request.next()).status, 204)
    request.say('cancel')
  }
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(open.length, 4)
  for (const release of open) release()
  // An open reply would hold the test process until the idle timer ends.
  for (const request of requests.slice(16)) {
    assert.equal((await request.next()).status, 204)
    request.say('cancel')
  }
})

test('malformed preview requests never reach the guest', async (t) => {
  const call = bridge(t, async () => {
    throw Error('reached the guest')
  })
  for (const request of [
    null,
    'GET /',
    { ...get, path: '@evil.test/' },
    { ...get, path: 'http://evil.test/' },
    { ...get, headers: 'Host: evil.test' },
    { ...get, body: 'text' },
  ])
    assert.match((await call(request).next()).error!, /Invalid preview request/)
  const body = new ArrayBuffer(8 * 1024 * 1024 + 1)
  assert.match((await call({ ...get, body }).next()).error!, /8 MiB/)
})

test('backend prefixes match whole segments and never the shell', () => {
  const api = ['/api', '/auth/']
  for (const path of ['/api', '/api/', '/api/notes', '/auth', '/auth/login'])
    assert.equal(isBackend(path, api), true, path)
  for (const path of ['/', '/apiary', '/app.js', '/x/api', '/__potty/sw.js'])
    assert.equal(isBackend(path, api), false, path)
  assert.equal(isBackend('/any/page', ['/']), true)
  assert.equal(isBackend('/__potty/', ['/']), false)
})

test('server headers cannot loosen the preview policy or redirect to loopback', () => {
  const site = 'https://preview.test'
  const read = (headers: [string, string][]) =>
    previewHeaders(headers, { port: 3000, site, url: site + '/api/old' })
  const loose = read([
    ['Content-Security-Policy', 'default-src *'],
    ['X-Frame-Options', 'DENY'],
    ['Service-Worker-Allowed', '/'],
    ['X-App', 'yes'],
  ])
  assert.equal(loose.get('Content-Security-Policy'), PREVIEW_CSP)
  assert.equal(loose.get('X-Frame-Options'), null)
  assert.equal(loose.get('Service-Worker-Allowed'), null)
  assert.equal(loose.get('X-App'), 'yes')
  for (const [from, to] of [
    ['/login?next=1', site + '/login?next=1'],
    ['new', site + '/api/new'],
    ['http://localhost:3000/a?b=1', site + '/a?b=1'],
    ['http://127.0.0.1:3000/a', site + '/a'],
    ['http://localhost:9000/a', 'http://localhost:9000/a'],
    ['https://example.org/', 'https://example.org/'],
  ] as const)
    assert.equal(read([['Location', from]]).get('Location'), to)
})

test('packaging rejects unsafe manifests, links and reserved files', (t) => {
  const app = { argv: ['/usr/local/bin/node'], port: 3000, backend: ['/api'] }
  assert.deepEqual(readManifest(JSON.stringify({ ...app, extra: 1 })), app)
  for (const change of [
    { argv: 'node server.mjs' },
    { argv: ['node'] },
    { port: 80 },
    { backend: [] },
    { backend: ['api'] },
    { backend: ['/api?x'] },
  ])
    assert.throws(
      () => readManifest(JSON.stringify({ ...app, ...change })),
      /app\.json/,
    )
  const root = mkdtempSync(join(tmpdir(), 'potty-branch-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'assets'))
  writeFileSync(join(root, 'assets/app.js'), '')
  staticFiles(root)
  symlinkSync('/etc/hostname', join(root, 'assets/leak'))
  assert.throws(() => staticFiles(root), /regular files/)
  rmSync(join(root, 'assets/leak'))
  mkdirSync(join(root, '__potty'))
  assert.throws(() => staticFiles(root), /__potty/)
})
