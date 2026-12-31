// A test-owned relay, trusted static origin, isolated Chromium contexts and
// synthetic HTTP handlers. No external discovery, auth or guest networking.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type Page } from 'playwright-core'
import { startRelay } from '../packaging/iroh-server.mjs'
import type {
  ServicePeer,
  openServicePeer,
} from '../packages/session/src/peer-service.ts'

const assets = new Map([
  ['/peer.mjs', readFileSync('packages/session/dist/peer-service.mjs')],
  ['/potty/iroh.js', readFileSync('dist/iroh/potty/iroh.js')],
  ['/potty/iroh_bg.wasm', readFileSync('dist/iroh/potty/iroh_bg.wasm')],
  ['/', Buffer.from('<title>Trusted publisher or receiver</title>')],
])

const home = mkdtempSync(join(tmpdir(), 'potty-peer-'))
const errors: string[] = []
let lab: Awaited<ReturnType<typeof startRelay>> | undefined
const server = createServer((req, res) => {
  const path = req.url ?? ''
  const bytes = assets.get(path)
  if (
    !bytes ||
    !lab ||
    req.method !== 'GET' ||
    req.headers.host !== new URL(origin).host
  )
    return res.writeHead(404).end()
  res.writeHead(200, {
    'Content-Type':
      path === '/'
        ? 'text/html'
        : path.endsWith('.wasm')
          ? 'application/wasm'
          : 'text/javascript',
    'Cache-Control': 'no-store',
    'Content-Security-Policy':
      "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' " +
      lab.url +
      ' ' +
      lab.url.replace('http:', 'ws:'),
  })
  res.end(bytes)
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const addr = server.address()
assert.ok(addr && typeof addr === 'object')
const origin = 'http://127.0.0.1:' + addr.port
let browser: Browser | undefined
type State = Window & {
  peer: ServicePeer
  seen: string[]
  cancelled: boolean
  stream: ReadableStreamDefaultReader<Uint8Array>
}

async function start(
  role: 'receive' | 'observe' | 'interactive',
  access?: 'observe' | 'interactive',
) {
  const page = await browser!.newPage()
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (req) => {
    if (
      new URL(req.url()).origin !== origin &&
      req.url() !== lab!.url + '/ping'
    )
      errors.push(req.url())
  })
  await page.goto(origin)
  const id = await page.evaluate(
    async ({ role, relay, path, access }) => {
      const sdk: { openServicePeer: typeof openServicePeer } = await import(
        path
      )
      const state = window as unknown as State
      state.seen = []
      state.cancelled = false
      const base = { assets: '/potty/', relay, expiresAt: Date.now() + 60000 }
      state.peer = await sdk.openServicePeer(
        role === 'receive'
          ? { ...base, role, access }
          : {
              ...base,
              role: 'publish',
              access: role,
              async serve(request) {
                if (request.headers.has('authorization'))
                  throw Error('Credential leaked')
                state.seen.push(request.method + ' ' + request.url)
                if (request.url.endsWith('/stream')) {
                  request.signal.addEventListener('abort', () => {
                    state.cancelled = true
                  })
                  return new Response(
                    new ReadableStream({
                      start(out) {
                        out.enqueue(Uint8Array.of(12))
                      },
                    }),
                  )
                }
                if (request.method === 'POST')
                  return new Response(await request.bytes(), { status: 201 })
                return new Response('ok', {
                  headers: { 'Set-Cookie': 'should-not-leak=1' },
                })
              },
            },
      )
      return state.peer.id
    },
    { role, access, relay: lab!.url, path: '/peer.mjs' },
  )
  assert.match(id, /^[a-f0-9]{64}$/)
  return { page, id }
}

function pair(page: Page, id: string) {
  return page.evaluate(
    (remote) => (window as unknown as State).peer.pair(remote),
    id,
  )
}
function get(page: Page) {
  return page.evaluate(async () => {
    const r = await (window as unknown as State).peer.fetch!(
      new Request('http://localhost/api?key=test', {
        headers: { authorization: 'Bearer test' },
      }),
    )
    return [r.status, r.headers.has('set-cookie'), await r.text()]
  })
}
function post(page: Page) {
  return page.evaluate(async () => {
    const r = await (window as unknown as State).peer.fetch!(
      new Request('http://localhost/submit', {
        method: 'POST',
        body: new Uint8Array(180000).fill(11),
      }),
    )
    const bytes = await r.bytes()
    return [r.status, bytes.length, bytes.every((byte) => byte === 11)]
  })
}
function stop(page: Page) {
  return page.evaluate(() => (window as unknown as State).peer.close())
}
try {
  lab = await startRelay(origin)
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  })
  const a = await start('observe')
  const b = await start('receive')
  const other = await start('receive')
  await assert.rejects(pair(a.page, a.id))
  await assert.rejects(get(b.page))
  await pair(a.page, b.id)
  await pair(b.page, a.id)
  await pair(other.page, a.id)
  await assert.rejects(get(other.page))
  await assert.rejects(pair(a.page, other.id))
  assert.deepEqual(await get(b.page), [200, false, 'ok'])
  await assert.rejects(post(b.page))
  assert.deepEqual(
    await a.page.evaluate(() => (window as unknown as State).seen),
    ['GET http://localhost/api?key=test'],
  )
  await Promise.all([stop(a.page), stop(b.page), stop(other.page)])
  const c = await start('interactive')
  const d = await start('receive')
  await pair(c.page, d.id)
  await pair(d.page, c.id)
  assert.deepEqual(await post(d.page), [201, 180000, true])
  assert.equal(
    await d.page.evaluate(async () => {
      const state = window as unknown as State
      const r = await state.peer.fetch!(new Request('http://localhost/stream'))
      state.stream = r.body!.getReader()
      return (await state.stream.read()).value?.[0]
    }),
    12,
  )
  await stop(c.page)
  await assert.rejects(
    d.page.evaluate(() => (window as unknown as State).stream.read()),
  )
  assert.equal(
    await c.page.evaluate(() => (window as unknown as State).cancelled),
    true,
  )
  await stop(d.page)
  await assert.rejects(get(d.page))
  for (const [source, maximum] of [
    ['observe', 'interactive'],
    ['interactive', 'observe'],
    ['interactive', 'interactive'],
  ] as const) {
    const sourcePeer = await start(source)
    const viewer = await start('receive', maximum)
    const writes = source === 'interactive' && maximum === 'interactive'
    await pair(sourcePeer.page, viewer.id)
    await pair(viewer.page, sourcePeer.id)
    assert.equal(
      await viewer.page.evaluate(
        () => (window as unknown as State).peer.access,
      ),
      writes ? 'interactive' : 'observe',
    )
    // More than the four active calls. The receiver queues the others.
    const results = await Promise.all(
      Array.from({ length: 8 }, () => get(viewer.page)),
    )
    for (const result of results) assert.deepEqual(result, [200, false, 'ok'])
    if (writes) assert.deepEqual(await post(viewer.page), [201, 180000, true])
    else assert.equal((await post(viewer.page))[0], 403)
    assert.equal(
      await sourcePeer.page.evaluate(
        () => (window as unknown as State).seen.length,
      ),
      writes ? 9 : 8,
    )
    const [closer, otherSide] =
      maximum === 'observe' ? [viewer, sourcePeer] : [sourcePeer, viewer]
    await stop(closer.page)
    // An idle viewer must notice revocation without issuing another request.
    await otherSide.page.waitForFunction(
      () => (window as unknown as State).peer.signal.aborted,
      undefined,
      { timeout: 10000 },
    )
    await otherSide.page.evaluate(
      () => (window as unknown as State).peer.closed,
    )
    await assert.rejects(get(viewer.page))
  }
  assert.deepEqual(errors, [])
  console.log(
    'Verified HTTP-only Iroh grants, peer denial, observation, writes, streaming and revocation on a local relay',
  )
} finally {
  await browser?.close()
  await lab?.close()
  server.close()
  server.closeAllConnections()
  rmSync(home, { recursive: true, force: true })
}
