// The native receiver owns a relay. Only a trusted browser origin, generated
// service, guest image and private release assets enter this loopback lab.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { hash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { buildSync } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { writeNotes } from '../examples/branch/build.mjs'
import { packReview } from '../packaging/review.mjs'
import { imageRoot } from '../packaging/review-images.mjs'
import { buildDiskPlan } from '../packaging/review-disk.mjs'
import type {
  Environment,
  ReviewDisk,
  createEnvironment,
} from '../packages/session/src/environment.ts'
import type {
  ServicePeer,
  openServicePeer,
} from '../packages/session/src/peer-service.ts'
import { outputDirectory } from './fixture.mjs'

const command = resolve(
  process.env.CARGO_TARGET_DIR ?? 'examples/iroh/target',
  'debug/examples/review-native',
)
const iroh = process.env.POTTY_IROH_ASSETS ?? 'dist/iroh/potty'
const image = readFileSync(join(imageRoot('node'), 'base.erofs'))
const profile = JSON.parse(
  readFileSync('packaging/branch-profile.json', 'utf8'),
)
const disk = buildDiskPlan(image, '/base.erofs', profile.ranges) as ReviewDisk
assert.equal(disk.sha256, profile.sha256)
const sdk = buildSync({
  stdin: {
    contents: `
    export {createEnvironment} from './packages/session/dist/environment.mjs'
    export {openServicePeer} from './packages/session/dist/peer-service.mjs'
  `,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
}).outputFiles[0]!.contents
const files = new Map<string, Uint8Array>([
  ['/', Buffer.from('<title>Trusted publisher</title>')],
  ['/sdk.mjs', sdk],
  ['/base.erofs', image],
])
for (const name of [
  'iroh.js',
  'iroh_bg.wasm',
  'worker.mjs',
  'unkernel.wasm',
  'ghostty.wasm',
])
  files.set(
    '/potty/' + name,
    readFileSync(
      join(
        name.startsWith('iroh') ? iroh : 'packages/session/dist/guest',
        name,
      ),
    ),
  )

outputDirectory()
const lab = mkdtempSync(resolve('.potty-dev/review-native-'))
const env = { HOME: lab, TMPDIR: lab, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' }
const cleanup: (() => Promise<void>)[] = []
const relays: string[] = []
let origin = ''
let browser: Browser | undefined
const server = createServer((req, res) => {
  const path = req.url ?? ''
  const data = files.get(path)
  if (
    !origin ||
    !data ||
    req.method !== 'GET' ||
    req.headers.host !== new URL(origin).host
  )
    return res.writeHead(404).end()
  const sources = relays.flatMap((url) => [url, url.replace('http:', 'ws:')])
  const type =
    path === '/'
      ? 'text/html'
      : path.endsWith('.wasm')
        ? 'application/wasm'
        : path.endsWith('.js') || path.endsWith('.mjs')
          ? 'text/javascript'
          : 'application/octet-stream'
  res.setHeader('content-type', type)
  res.setHeader('cache-control', 'no-store')
  res.setHeader(
    'content-security-policy',
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self' " +
      sources.join(' '),
  )
  if (path === '/base.erofs') {
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '')
    if (!range) return res.writeHead(416).end()
    const start = Number(range[1]),
      end = Number(range[2])
    if (start > end || end >= data.length) return res.writeHead(416).end()
    return res
      .writeHead(206, {
        'Content-Range': 'bytes ' + start + '-' + end + '/' + data.length,
      })
      .end(data.subarray(start, end + 1))
  }
  res.end(data)
})

async function native(path: string, ttl = 90) {
  const child = spawn(command, [origin, path, String(ttl)], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: (ttl + 15) * 1000,
  })
  const done = once(child, 'close')
  const rows = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let error = false
  child.stderr.on('data', () => {
    error = true
  })
  child.stdin.on('error', () => {
    error = true
  })
  cleanup.push(async () => {
    if (child.exitCode === null) child.kill()
    await done
  })
  async function next(event: string) {
    let timer: ReturnType<typeof setTimeout>
    const guard = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(Error('No ' + event + ' from native client')),
        15000,
      )
    })
    const line = await Promise.race([rows.next(), guard]).finally(() =>
      clearTimeout(timer),
    )
    assert(!line.done, 'Native process exited before ' + event)
    const result = JSON.parse(line.value)
    assert.equal(result.event, event)
    return result
  }
  const info = await next('ready')
  const id: string = info.id
  const relay: string = info.relay
  assert.match(id, /^[a-f0-9]{64}$/)
  assert.match(relay, /^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/)
  assert.equal(info.path, path)
  assert(
    info.expiresAt > Date.now() && info.expiresAt <= Date.now() + ttl * 1000,
  )
  relays.push(relay)
  return {
    id,
    relay,
    path,
    next,
    expiresAt: Number(info.expiresAt),
    send(line: string) {
      child.stdin.write(line + '\n')
    },
    async finish(event: 'closed' | 'expired' | 'refused') {
      await next(event)
      assert.deepEqual(await done, [event === 'refused' ? 1 : 0, null])
      assert(!error)
    },
  }
}

type State = Window & {
  app: Environment
  peer: ServicePeer
  seen: string[]
  cancelled: boolean
}
try {
  const review = packReview(await writeNotes(join(lab, 'project')))
  files.set('/fixture.bin', review)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  origin = 'http://127.0.0.1:' + address.port
  const expired = await native('/api/notes', 1)
  await expired.finish('expired')
  const early = await native('/api/notes')
  early.send('get')
  await early.finish('refused')
  const receiver = await native('/api/notes')
  const interrupted = await native('/api/ticks')
  const stopped = await native('/api/ticks')
  const wrong = await native('/api/notes')
  const expiring = await native('/api/ticks')
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env,
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  })
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const errors: string[] = []
  page.on('pageerror', () => errors.push('browser error'))
  page.on('websocket', (socket) => {
    if (
      !relays.some(
        (url) => socket.url() === url.replace('http:', 'ws:') + '/relay',
      )
    )
      errors.push('unexpected WebSocket')
  })
  await page.route('**/*', (route) => {
    const url = route.request().url()
    if (
      new URL(url).origin === origin ||
      relays.some((relay) => url === relay + '/ping')
    )
      return route.continue()
    errors.push('unexpected browser request')
    return route.abort()
  })
  await page.goto(origin)
  await page.evaluate(
    async ({ module, disk, sha256 }) => {
      const api: { createEnvironment: typeof createEnvironment } = await import(
        module
      )
      const state = window as unknown as State
      const bytes = new Uint8Array(
        await (await fetch('/fixture.bin')).arrayBuffer(),
      )
      state.app = api.createEnvironment({ disk, artifact: { bytes, sha256 } })
      await state.app.start()
    },
    { module: '/sdk.mjs', disk, sha256: hash('sha256', review) },
  )

  async function approve(
    client: Awaited<ReturnType<typeof native>>,
    allowed = client.id,
    lifetime = 30000,
  ) {
    const publisher = await page.evaluate(
      async ({ module, relay, id, path, expiresAt }) => {
        const api: { openServicePeer: typeof openServicePeer } = await import(
          module
        )
        const state = window as unknown as State
        const app = state.app
        const [service] = app.services()
        if (
          !service ||
          app.services().length !== 1 ||
          service === app.manifest.development
        )
          throw Error('Expected one compiled API')
        state.seen = []
        state.cancelled = false
        state.peer = await api.openServicePeer({
          assets: '/potty/',
          relay,
          role: 'publish',
          access: 'observe',
          expiresAt,
          signal: app.signal,
          serve(request) {
            if (
              request.method !== 'GET' ||
              request.url !== 'http://localhost' + path ||
              [...request.headers.keys()].length
            )
              throw Error('Request outside selected scope')
            state.seen.push(path)
            request.signal.addEventListener(
              'abort',
              () => {
                state.cancelled = true
              },
              { once: true },
            )
            return app.fetchGuest(request, service)
          },
        })
        await state.peer.pair(id)
        return state.peer.id
      },
      {
        module: '/sdk.mjs',
        relay: client.relay,
        id: allowed,
        path: client.path,
        expiresAt: Math.min(client.expiresAt, Date.now() + lifetime),
      },
    )
    assert.match(publisher, /^[0-9a-f]{64}$/)
    assert.notEqual(publisher, client.id)
    client.send('pair ' + publisher)
    await client.next('paired')
  }
  const stop = () =>
    page.evaluate(() => (window as unknown as State).peer.close())
  const seen = () => page.evaluate(() => (window as unknown as State).seen)
  await approve(receiver)
  for (let i = 0; i < 2; i++) {
    receiver.send('get')
    await receiver.next('body')
    const result = await receiver.next('response')
    assert.deepEqual(result, {
      event: 'response',
      status: 200,
      notes: 3,
      linuxArm64: true,
      bytes: result.bytes,
    })
    assert(result.bytes > 128)
  }
  assert.deepEqual(await seen(), ['/api/notes', '/api/notes'])
  receiver.send('stop')
  await receiver.finish('closed')
  await stop()

  await approve(wrong, receiver.id)
  wrong.send('get')
  await wrong.finish('refused')
  assert.deepEqual(await seen(), [])
  await stop()

  for (const client of [stopped, expiring, interrupted]) {
    await approve(client, client.id, client === expiring ? 2000 : 30000)
    client.send('get')
    // Wait until the native process has consumed a complete body frame.
    // Neither a queued request nor just response headers count as streaming.
    await client.next('body')
    if (client === interrupted) client.send('stop')
    else if (client === stopped) await stop()
    else await page.evaluate(() => (window as unknown as State).peer.closed)
    await client.finish(client === interrupted ? 'closed' : 'refused')
    assert.deepEqual(await seen(), ['/api/ticks'])
    await page.waitForFunction(
      () => (window as unknown as State).cancelled,
      undefined,
      { timeout: 5000 },
    )
    await stop()
  }
  await page.evaluate(() => (window as unknown as State).app.dispose())
  assert.deepEqual(errors, [])
  console.log(
    'Verified native Iroh receiver over a dedicated loopback relay, two browser Linux SQLite reads, rejected peer, stream revocation and expiry',
  )
} finally {
  await browser?.close()
  await Promise.all(cleanup.map((close) => close()))
  server.close()
  server.closeAllConnections()
  rmSync(lab, { recursive: true, force: true })
}
