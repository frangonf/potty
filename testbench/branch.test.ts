import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync } from 'node:zlib'
import { serveBranch } from '../packaging/branch-server.mjs'
import { startupImage } from './branch-startup.ts'
import { test, type TestContext } from 'node:test'
import {
  isBackend,
  previewHeaders,
  PREVIEW_CSP,
} from '../apps/workspace/src/branch-http.ts'
import { readManifest, staticFiles } from '../packaging/branch.mjs'
import { createAppServer as server } from '../dist/runtime/packages/session/app.mjs'
import { guestOptions as options } from '../dist/runtime/packages/session/options.mjs'
import type { GuestOptions } from '../packages/session/src/guest.ts'

const createAppServer =
  server as typeof import('../packages/session/src/app.ts').createAppServer
const guestOptions =
  options as typeof import('../packages/session/src/options.ts').guestOptions

type Send = Parameters<typeof createAppServer>[0]
type Reply = {
  status?: number
  headers?: [string, string][]
  chunk?: Uint8Array
  done?: true
  error?: string
}
const get = { path: '/api', method: 'GET', headers: [], body: null }

function bridge(t: TestContext, send: Send, idle?: number) {
  const app = createAppServer(send, idle)
  t.after(() => app.cancelAll())
  return Object.assign(connect(t, app), { app })
}

function connect(t: TestContext, app: ReturnType<typeof createAppServer>) {
  const { port1, port2 } = new MessageChannel()
  app.serve(port1)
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

test(
  'reset cancels active and queued requests across all preview ports',
  { timeout: 3000 },
  async (t) => {
    const paths: string[] = []
    const call = bridge(t, async (path) => {
      paths.push(path)
      return new Response('ok')
    })
    const second = connect(t, call.app)
    const held = Array.from({ length: 16 }, () => call(get))
    await Promise.all(held.map((request) => request.next()))
    const queued = second({ ...get, path: '/write', method: 'POST' })
    // The invalid request on the same port is answered immediately after enqueue.
    assert.match((await second(null).next()).error!, /Invalid preview request/)
    call.app.cancelAll()
    for (const request of [...held, queued])
      assert.match((await request.next()).error!, /reset/)
    // A buffered upload can arrive after the restore has finished.
    const late = { ...get, path: '/write', method: 'POST' }
    for (const old of [call, second])
      assert.match((await old(late).next()).error!, /reset/)
    const current = connect(t, call.app)
    assert.equal((await current(get).next()).status, 200)
    assert.equal(paths.includes('/write'), false)
  },
)

test(
  'timeouts free slots stalled on headers and body reads',
  { timeout: 3000 },
  async (t) => {
    let cancelled = 0
    const call = bridge(
      t,
      async (path, init) => {
        if (path === '/headers')
          return new Promise<Response>((_, reject) => {
            init.signal!.addEventListener('abort', () =>
              reject(init.signal!.reason),
            )
          })
        if (path === '/body')
          return new Response(
            new ReadableStream({
              cancel() {
                cancelled++
              },
            }),
          )
        return new Response(null, { status: 204 })
      },
      100,
    )
    const held = Array.from({ length: 16 }, (_, i) =>
      call({ ...get, path: i % 2 ? '/headers' : '/body' }),
    )
    await Promise.all(
      held.map(async (request, i) => {
        if (i % 2 === 0) {
          assert.equal((await request.next()).status, 200)
          request.say('pull')
        }
        assert.match((await request.next()).error!, /timed out/)
      }),
    )
    assert.equal(cancelled, 8)
    const queued = call(get)
    assert.equal((await queued.next()).status, 204)
    queued.say('cancel')
  },
)

test(
  'body limits apply before queuing and cancellation returns the bytes',
  { timeout: 3000 },
  async (t) => {
    const call = bridge(
      t,
      async () => new Response(null, { status: 204 }),
      1500,
    )
    const held = Array.from({ length: 16 }, () => call(get))
    await Promise.all(held.map((request) => request.next()))
    const post = {
      ...get,
      method: 'POST',
      body: new ArrayBuffer(8 * 1024 * 1024),
    }
    const queued = Array.from({ length: 4 }, () => call(post))
    const tooLarge = call({
      ...post,
      body: new ArrayBuffer(post.body.byteLength + 1),
    })
    assert.match((await tooLarge.next()).error!, /8 MiB/)
    assert.match(
      (await call({ ...post, body: new ArrayBuffer(1) }).next()).error!,
      /budget/,
    )
    queued[0]!.say('cancel')
    await queued[0]!.next()
    const replacement = call(post)
    for (const request of held) request.say('cancel')
    for (const request of [...queued.slice(1), replacement]) {
      assert.equal((await request.next()).status, 204)
      request.say('cancel')
    }
  },
)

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

test('compressed host assets retain decoded bytes and ranges stay on the original representation', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'potty-host-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const data = Buffer.from('offline'.repeat(100))
  const br = brotliCompressSync(data)
  for (const name of ['host', 'preview']) {
    const dir = join(root, name)
    mkdirSync(dir)
    for (const file of ['test.wasm', 'base.erofs']) {
      writeFileSync(join(dir, file), data)
      writeFileSync(join(dir, file + '.br'), br)
    }
  }
  const lab = await serveBranch(root)
  t.after(() => lab.close())
  const url = lab.host + '/test.wasm'
  const headers = { 'Accept-Encoding': 'gzip, br' }
  const zipped = await fetch(url, { headers })
  assert.equal(zipped.headers.get('content-type'), 'application/wasm')
  assert.equal(zipped.headers.get('content-encoding'), 'br')
  assert.equal(zipped.headers.get('vary'), 'Accept-Encoding')
  assert.equal(Number(zipped.headers.get('content-length')), br.length)
  assert.deepEqual(Buffer.from(await zipped.arrayBuffer()), data)
  const weighted = await fetch(url, {
    headers: { 'Accept-Encoding': 'gzip, br;q=1.0' },
  })
  assert.equal(weighted.headers.get('content-encoding'), 'br')
  await weighted.body?.cancel()
  assert.equal((await fetch(url + '.br')).status, 404)
  const plain = await fetch(url, {
    headers: {
      'Accept-Encoding': 'br;q=0, identity',
      'If-None-Match': zipped.headers.get('etag')!,
    },
  })
  assert.equal(plain.status, 200)
  assert.equal(plain.headers.get('content-encoding'), null)
  assert.deepEqual(Buffer.from(await plain.arrayBuffer()), data)
  for (const resource of [url, lab.host + '/base.erofs']) {
    const range = await fetch(resource, {
      headers: { ...headers, Range: 'bytes=3-9' },
    })
    assert.equal(range.status, 206)
    assert.equal(range.headers.get('content-encoding'), null)
    assert.equal(range.headers.get('content-range'), 'bytes 3-9/700')
    assert.deepEqual(
      Buffer.from(await range.arrayBuffer()),
      data.subarray(3, 10),
    )
  }
  for (const resource of [
    lab.preview + '/test.wasm',
    lab.host + '/base.erofs',
  ]) {
    const raw = await fetch(resource, { headers })
    assert.equal(raw.headers.get('content-encoding'), null)
    await raw.body?.cancel()
  }
})

test('only an offline app can prefetch bounded ranges of its matching image', () => {
  const sha256 = 'ab'.repeat(32)
  const distro = '/base.' + sha256.slice(0, 16) + '.erofs'
  const profile = { sha256, bytes: 1024 * 1024, ranges: [[4096, 8192]] }
  const parse = (prefetch: unknown, image: GuestOptions['distro'] = distro) =>
    guestOptions(
      {
        distro: image,
        app: {
          url: '/app.tar.gz',
          sha256,
          argv: ['/usr/local/bin/node'],
          port: 3000,
          prefetch,
        } as GuestOptions['app'],
      },
      'https://potty.test',
    ).app
  const parsed = parse(profile)!
  assert.deepEqual(parsed.prefetch, profile)
  profile.ranges[0]![0] = 0
  assert.deepEqual(parsed.prefetch?.ranges, [[4096, 8192]])
  // The trace is ordered by first use. Adjoining disjoint ranges can
  // appear in reverse order and can end exactly at a cache boundary.
  const block = 512 * 1024
  const adjacent = [
    [block, 4096],
    [4096, block - 4096],
    [0, 4096],
  ]
  assert.deepEqual(
    parse({ ...profile, ranges: adjacent })?.prefetch?.ranges,
    adjacent,
  )
  assert.throws(() => parse(profile, '/other.erofs'), /prefetch/)
  assert.throws(() => parse(profile, { url: distro, sha256 }), /prefetch/)
  for (const change of [
    { bytes: 0 },
    { sha256: 'ab' },
    { sha256: 'cd'.repeat(32) },
    { ranges: [] },
    { ranges: [[0, 1, 2]] },
    { ranges: [[-4096, 4096]] },
    { ranges: [[0, 0]] },
    { ranges: [[0, 1024 * 1024]] },
    { ranges: [[4096, block]] },
    { ranges: [[block - 4096, 8192]] },
    {
      ranges: [
        [0, 4096],
        [0, 4096],
      ],
    },
    {
      ranges: [
        [4096, 8192],
        [0, 8192],
      ],
    },
    {
      ranges: [
        [0, 16384],
        [4096, 4096],
      ],
    },
    { ranges: [[4096, 0.1]] },
    { ranges: [[profile.bytes, 4096]] },
    { ranges: Array(257).fill([0, 4096]) },
    {
      bytes: 129 * block,
      ranges: Array.from({ length: 129 }, (_, i) => [i * block, block]),
    },
  ])
    assert.throws(() => parse({ ...profile, ...change }), /prefetch/)
})

test('the app disk reuses prefetched bytes and rejects a changed image on demand', async (t) => {
  const { openAppImage } =
    await import('../dist/runtime/packages/session/app-image.mjs')
  const root = mkdtempSync(join(tmpdir(), 'potty-app-image-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'host'))
  mkdirSync(join(root, 'preview'))
  const file = join(root, 'host/base.erofs')
  const data = Buffer.alloc(128 * 1024)
  for (let i = 0; i < data.length; i++) data[i] = i % 251
  writeFileSync(file, data)
  const lab = await serveBranch(root)
  t.after(() => lab.close())
  const url = lab.host + '/base.erofs'
  const ranges = [[65536, 8192]]
  await assert.rejects(
    openAppImage(url, { bytes: data.length + 4096, ranges }),
    /size/,
  )
  const disk = await openAppImage(url, { bytes: data.length, ranges })
  assert.equal(disk.readOnly, true)
  const slice = Buffer.alloc(6000)
  await disk.read(65600, [slice])
  assert.deepEqual(slice, data.subarray(65600, 71600))
  assert.ok(disk.stats)
  assert.equal(disk.stats.requests, 2, 'one probe and one shared range')
  assert.equal(disk.stats.bytes, 4096 + 8192)
  await disk.read(4096, [slice])
  assert.deepEqual(slice, data.subarray(4096, 10096))
  writeFileSync(file, Buffer.alloc(data.length, 255))
  utimesSync(file, 1, 1)
  await assert.rejects(async () => disk.read(32768, [slice]), /image changed/)
})

test('Node and FastAPI startup hints bind the exact image and runtime', async () => {
  const { imagePrefetch } = await import('../packaging/branch-profile.mjs')
  const node = '/usr/local/bin/node'
  const python = '/usr/local/bin/python3'
  const profile = (name: string) =>
    JSON.parse(
      readFileSync(new URL('../packaging/' + name, import.meta.url), 'utf8'),
    )
  const nodeProfile = profile('branch-profile.json')
  const pythonProfile = profile('branch-fastapi-profile.json')
  const select = (program: string, sha256: string) =>
    imagePrefetch(program, sha256, nodeProfile, pythonProfile)
  for (const [command, hints] of [
    [node, nodeProfile],
    [python, pythonProfile],
  ] as const) {
    const { sha256 } = hints
    const runtime = command === node ? 'node' : 'fastapi'
    const prefetchBytes = hints.ranges.reduce(
      (total: number, [, length]: [number, number]) => total + length,
      0,
    )
    const image = {
      file: 'base.' + sha256.slice(0, 16) + '.erofs',
      bytes: hints.bytes,
      sha256,
      prefetchBytes,
    }
    assert.deepEqual(startupImage(image, runtime, true), {
      profile: runtime,
      sha256,
      bytes: image.bytes,
      prefetchBytes,
    })
    const fallback = { ...image, prefetchBytes: 0 }
    assert.equal(startupImage(fallback, runtime, false).profile, 'fallback')
    assert.throws(() => startupImage(fallback, runtime, true), {
      message: `Missing pinned ${runtime} startup profile for ${sha256} (${image.bytes} bytes). Review the image and refresh its ranges.`,
    })
    assert.throws(() =>
      startupImage(image, runtime === 'node' ? 'fastapi' : 'node', true),
    )
    assert.throws(() =>
      startupImage({ ...image, bytes: image.bytes - 4096 }, runtime, true),
    )
    assert.throws(() =>
      startupImage(
        { ...image, prefetchBytes: prefetchBytes - 4096 },
        runtime,
        true,
      ),
    )
    assert.equal(select(command, sha256), hints)
    const changed = sha256.slice(0, 63) + (sha256.endsWith('0') ? '1' : '0')
    assert.throws(() =>
      startupImage({ ...image, sha256: changed }, runtime, true),
    )
    assert.equal(select(command, changed), undefined)
    const guest = guestOptions(
      {
        distro: '/base.' + sha256.slice(0, 16) + '.erofs',
        app: {
          url: '/app.tar.gz',
          argv: [command],
          port: 3000,
          sha256: 'ab'.repeat(32),
          prefetch: hints,
        },
      },
      'https://potty.test',
    )
    assert.deepEqual(guest.app?.prefetch, hints)
  }
  assert.equal(select('/bin/sh', nodeProfile.sha256), undefined)
  assert.equal(select(node, pythonProfile.sha256), undefined)
  assert.equal(select(python, nodeProfile.sha256), undefined)
})
