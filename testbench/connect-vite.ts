// A real, trusted local Vite server calling Node + SQLite inside a disposable
// browser Linux guest. No credentials in the frontend or the app artifact.
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { once } from 'node:events'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { writeNotes } from '../examples/branch/build.mjs'
import { startConnection } from '../apps/cli/src/connect.ts'
import { viteReviewProxy } from '../packages/network/dist/connect-proxy.mjs'
import {
  copyGuestAssets,
  copyPreviewAssets,
} from '../packages/session/src/assets.mjs'
import { packReview } from '../packaging/review.mjs'
import { imageRoot } from '../packaging/review-images.mjs'
import { buildDiskPlan } from '../packaging/review-disk.mjs'
import { serveReview } from '../packaging/review-server.mjs'
import type { Environment } from '../packages/session/src/environment.ts'

const viteRoot = process.env.POTTY_NATIVE_VITE
assert(viteRoot, 'Set POTTY_NATIVE_VITE or run sh testbench/review-native.sh')
const version = JSON.parse(
  readFileSync('examples/review-vite/runtime/package.json', 'utf8'),
).dependencies.vite
assert.equal(
  JSON.parse(readFileSync(join(viteRoot, 'package.json'), 'utf8')).version,
  version,
)
const image = join(imageRoot('node'), 'base.erofs')
const profile = JSON.parse(
  readFileSync('packaging/branch-profile.json', 'utf8'),
)
const disk = buildDiskPlan(readFileSync(image), '/base.erofs', profile.ranges)
assert.equal(disk.sha256, profile.sha256)
const { createServer: createVite } = await import(
  pathToFileURL(join(viteRoot, 'dist/node/index.js')).href
)
const root = mkdtempSync(join(tmpdir(), 'potty-vite-proxy-'))
const host = join(root, 'host')
const local = join(root, 'local')
let browser: Browser | undefined
let lab: Awaited<ReturnType<typeof serveReview>> | undefined
let grant: Awaited<ReturnType<typeof startConnection>> | undefined
let reverse: Awaited<ReturnType<typeof startConnection>> | undefined
const requests: string[] = []
let sharedStreamClosed = false
const backend = createServer((req, res) => {
  requests.push(req.method + ' ' + req.url)
  if (req.url === '/api/events') {
    assert.equal(req.headers.accept, 'text/event-stream')
    assert.equal(req.headers.cookie, undefined)
    assert.equal(req.headers.authorization, undefined)
    res.once('close', () => {
      sharedStreamClosed = true
    })
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'set-cookie': 'blocked=1',
    })
    res.write('data: live from local\n\n')
    return
  }
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(
    JSON.stringify({
      notes: [{ id: 1, text: 'Approved local response' }],
      server: 'Test-owned backend',
    }),
  )
})
let vite: { listen(): Promise<unknown>; close(): Promise<void> } | undefined
// Reserve an exact port until the strict Vite listener is ready.
const server = createServer()
try {
  for (const name of [host, local]) mkdirSync(name)
  await copyGuestAssets(join(host, 'potty'))
  await copyPreviewAssets(join(root, 'preview'), {
    hostOrigin: 'https://owner.invalid',
  })
  copyFileSync(image, join(host, 'base.erofs'))
  const project = await writeNotes(join(root, 'application'))
  // Extend the disposable backend only. A short first response asks the
  // real EventSource to reconnect. Its resumed stream stays open until the
  // frontend cancels it, so a buffering bridge will time out here.
  buildSync({
    stdin: {
      contents:
        readFileSync('examples/branch/src/server.ts', 'utf8') +
        `
        app.get('/api/events', (c) => {
          if (c.req.header('accept') !== 'text/event-stream')
            return c.text('Expected event stream', 400)
          const resume = c.req.header('last-event-id')
          return new Response(new ReadableStream({
            start(out) {
              const next = resume === 'note-1'
              out.enqueue(new TextEncoder().encode(next
                ? 'data: resumed from guest\\n\\n'
                : 'retry: 100\\nid: note-1\\ndata: first from guest\\n\\n'))
              if (!next) out.close()
            }
          }), {headers: {'content-type': 'text/event-stream'}})
        })
      `,
      resolveDir: resolve('examples/branch/src'),
      loader: 'ts',
    },
    platform: 'node',
    bundle: true,
    format: 'esm',
    outfile: join(project, 'server/server.mjs'),
  })
  const artifact = packReview(project)
  const sha256 = hash('sha256', artifact)
  writeFileSync(join(host, 'payload.bin'), artifact)
  writeFileSync(
    join(host, 'index.html'),
    '<title>Trusted host</title><main></main>',
  )
  buildSync({
    stdin: {
      contents: `
      import {createEnvironment} from './packages/session/dist/environment.mjs'
      import {mountPreview} from './packages/session/dist/preview.mjs'
      import {pairService} from './packages/network/src/connect.ts'
      export async function start(disk,sha256,code) {
        const bytes=new Uint8Array(await (await fetch('/payload.bin')).arrayBuffer())
        const app=createEnvironment({disk,artifact:{bytes,sha256}})
        await app.start()
        const [service]=app.services()
        await pairService(code,{serve(request){
          if(request.headers.get('last-event-id') === 'note-1')
            request.signal.addEventListener('abort',()=>{window.streamCancelled=true})
          return app.fetchGuest(request,service)
        },signal:app.signal})
        window.app=app
      }
      export async function share(code) {
        const app=window.app
        const link=await pairService(code,{signal:app.signal})
        const access=app.connect(app.services()[0],link.fetch,{expiresAt:link.expiresAt})
        void link.closed.then(access.close)
        const origin='http://'+crypto.randomUUID()+'.localhost:'+location.port
        const preview=mountPreview(document.querySelector('main'),{environment:app,origin})
        await preview.ready
      }
    `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    outfile: join(host, 'client.js'),
  })
  lab = await serveReview(root, { local: true })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const clientOrigin = 'http://127.0.0.1:' + addr.port
  grant = await startConnection({
    mode: 'connect',
    origin: lab.origin,
    clientOrigin,
    port: 0,
  })
  const plugin = viteReviewProxy({
    origin: clientOrigin,
    port: grant.port,
    key: grant.clientKey!,
    sameOriginRoutes: [
      { method: 'GET', path: '/api/notes' },
      { method: 'POST', path: '/api/notes' },
    ],
    eventSourcePaths: ['/api/events'],
  })
  writeFileSync(
    join(local, 'index.html'),
    '<output></output><script type=module src="/client.js"></script>',
  )
  writeFileSync(
    join(local, 'client.js'),
    `
    const original=await (await fetch('/api/notes')).json()
    const changed=await (await fetch('/api/notes',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({text:'Vite through loopback'})
    })).json()
    document.querySelector('output').textContent=JSON.stringify({
      before:original.notes.length,after:changed.notes.length,
      last:changed.notes.at(-1).text,server:changed.server,
    })
  `,
  )
  vite = await createVite({
    root: local,
    configFile: false,
    envDir: false,
    server: { hmr: false },
    plugins: [plugin],
  })
  server.close()
  await once(server, 'close')
  await vite!.listen()
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    ],
  })
  const owner = await browser.newPage()
  const client = await browser.newPage()
  let exposed = false
  client.on('request', (request) => {
    if (request.headers()['x-potty-key']) exposed = true
  })
  await owner.goto(lab.origin)
  await owner.evaluate(
    async ({ path, disk, sha256, code }) => {
      const sdk = await import(path)
      await sdk.start(disk, sha256, code)
    },
    { path: '/client.js', disk, sha256, code: grant.code },
  )
  await client.goto(clientOrigin)
  await client.getByText('Vite through loopback', { exact: false }).waitFor()
  const data = JSON.parse(await client.locator('output').innerText())
  assert.equal(data.before, 3)
  assert.equal(data.after, 4)
  assert.equal(data.last, 'Vite through loopback')
  assert.match(data.server, /linux arm64$/)
  assert.deepEqual(
    await client.evaluate(async () => {
      document.cookie = 'fixture=private; SameSite=Strict'
      const query = await fetch('/api/notes?page=2')
      const blocked = await fetch('/api/cookies')
      const marked = await fetch('/api/cookies', {
        headers: { 'X-Potty-Proxy': '1' },
      })
      return [
        query.status,
        blocked.status,
        marked.status,
        (await marked.json()).cookie,
      ]
    }),
    [403, 403, 200, false],
  )
  assert.equal(
    await owner.evaluate(async (frontend) => {
      try {
        return (await fetch(frontend + '/api/notes')).status
      } catch {
        return 'denied'
      }
    }, clientOrigin),
    'denied',
  )
  function events(expected: number) {
    return new Promise<string[]>((resolve, reject) => {
      const source = new EventSource('/api/events')
      const seen: string[] = []
      const guard = setTimeout(() => {
        source.close()
        reject(Error('EventSource stalled'))
      }, 15000)
      source.onmessage = ({ data }) => {
        seen.push(data)
        if (seen.length === expected) {
          source.close()
          clearTimeout(guard)
          resolve(seen)
        }
      }
    })
  }
  assert.deepEqual(await client.evaluate(events, 2), [
    'first from guest',
    'resumed from guest',
  ])
  await owner.waitForFunction(
    () => (window as Window & { streamCancelled?: boolean }).streamCancelled,
    undefined,
    { timeout: 10000 },
  )
  const source = await client.evaluate(async () =>
    (
      await Promise.all(
        ['/client.js', '/@vite/client', '/@vite/env'].map(async (path) =>
          (await fetch(path)).text(),
        ),
      )
    ).join('\n'),
  )
  assert.ok(!source.includes(grant.clientKey!) && !source.includes(grant.code))
  assert.ok(!source.toLowerCase().includes('x-potty-proxy') && !exposed)
  type Page = Window & { app: Environment }
  await owner.evaluate(() => (window as unknown as Page).app.reset())
  await grant.closed
  assert.equal(
    await client.evaluate(() => fetch('/api/notes').then((r) => r.status)),
    502,
  )
  backend.listen(0, '127.0.0.1')
  await once(backend, 'listening')
  const address = backend.address()
  assert.ok(address && typeof address === 'object')
  reverse = await startConnection({
    mode: 'share',
    origin: lab.origin,
    port: address.port,
  })
  await owner.evaluate(
    async ({ path, code }) => {
      const sdk = await import(path)
      await sdk.share(code)
    },
    { path: '/client.js', code: reverse.code },
  )
  const preview = owner.frameLocator('main iframe').frameLocator('iframe')
  await preview.getByText('Approved local response').waitFor()
  const content = await preview.locator('body').elementHandle()
  const frame = await content.ownerFrame()
  assert.ok(frame)
  assert.deepEqual(await frame.evaluate(events, 1), ['live from local'])
  for (let i = 0; !sharedStreamClosed && i < 100; i++) await delay(50)
  assert.ok(
    sharedStreamClosed,
    'Stopping preview EventSource must close the backend response',
  )
  await preview.getByLabel('Note').fill('unauthorized write')
  await preview.getByRole('button', { name: 'Add' }).click()
  await preview
    .getByRole('alert')
    .filter({ hasText: 'Writes disabled' })
    .waitFor()
  assert.deepEqual(requests, ['GET /api/notes', 'GET /api/events'])
  await owner.evaluate(() => (window as unknown as Page).app.dispose())
  await reverse.closed
  console.log(
    'Verified local Vite ' +
      version +
      ', browser ' +
      data.server +
      ', unmodified fetch to SQLite, SSE resume and cancellation, reset revocation and isolated preview to local GET-only SSE backend',
  )
} finally {
  grant?.close()
  reverse?.close()
  backend.close()
  backend.closeAllConnections()
  await browser?.close()
  await lab?.close()
  if (server.listening) server.close()
  server.closeAllConnections()
  await vite?.close()
  rmSync(root, { recursive: true, force: true })
}
