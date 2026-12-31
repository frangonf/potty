// Real loopback Vite frontend and an isolated browser Linux WebSocket server.
// Only the disposable project contains the echo server. The helper is emitted
// separately and no browser or guest receives the local development key.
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
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import type { startConnection } from '../apps/cli/src/connect.ts'
import { viteReviewProxy } from '../packages/network/dist/connect-proxy.mjs'
import { copyGuestAssets } from '../packages/session/src/assets.mjs'
import type { Environment } from '../packages/session/src/environment.ts'
import { packReview } from '../packaging/review.mjs'
import { imageRoot } from '../packaging/review-images.mjs'
import { buildDiskPlan } from '../packaging/review-disk.mjs'
import { serveReview } from '../packaging/review-server.mjs'
import { outputDirectory } from './fixture.mjs'

const workspace = process.argv.includes('--workspace')
const viteRoot = process.env.POTTY_NATIVE_VITE
assert(viteRoot, 'Set POTTY_NATIVE_VITE or run sh testbench/review-native.sh')
const vitePackage = JSON.parse(
  readFileSync(join(viteRoot, 'package.json'), 'utf8'),
)
assert.equal(
  vitePackage.version,
  JSON.parse(readFileSync('examples/review-vite/runtime/package.json', 'utf8'))
    .dependencies.vite,
)
const { createServer: createVite } = await import(
  pathToFileURL(join(viteRoot, 'dist/node/index.js')).href
)
const { startConnection: connect } = (await import(
  new URL('../dist/runtime/apps/cli/connect.mjs', import.meta.url).href
)) as { startConnection: typeof startConnection }
const image = join(imageRoot('node'), 'base.erofs')
const profile = JSON.parse(
  readFileSync('packaging/branch-profile.json', 'utf8'),
)
const disk = buildDiskPlan(readFileSync(image), '/base.erofs', profile.ranges)
assert.equal(disk.sha256, profile.sha256)
const root = mkdtempSync(join(tmpdir(), 'potty-vite-ws-'))
const host = join(root, 'host')
const local = join(root, 'frontend')
const project = join(root, 'application')
const reserve = createServer()
const foreign = createServer((_req, res) => res.end('Other synthetic origin'))
let browser: Browser | undefined
let site: Awaited<ReturnType<typeof serveReview>> | undefined
let grant: Awaited<ReturnType<typeof startConnection>> | undefined
let vite: { listen(): Promise<unknown>; close(): Promise<void> } | undefined
try {
  for (const dir of [
    host,
    local,
    join(root, 'preview'),
    join(project, 'server'),
    join(project, 'dist'),
  ])
    mkdirSync(dir, { recursive: true })
  await copyGuestAssets(join(host, 'potty'))
  copyFileSync(image, join(host, 'base.erofs'))
  if (workspace) {
    // Two services exercise revocation of pending consent when a reviewer
    // switches the service selection. Only the API has an echo socket.
    writeFileSync(
      join(project, 'app.json'),
      JSON.stringify({
        version: 1,
        runtime: 'node',
        network: 'offline',
        preview: { service: 'api', layout: 'split' },
        services: {
          api: {
            argv: ['/usr/local/bin/node', 'server.mjs'],
            port: 3000,
            paths: ['/api'],
          },
          other: {
            argv: ['/usr/local/bin/node', 'status.mjs'],
            port: 4050,
            paths: ['/check'],
          },
        },
      }),
    )
    writeFileSync(
      join(project, 'server/status.mjs'),
      "import{createServer}from'node:http'; createServer((_,r)=>r.end('ok')).listen(4050,'127.0.0.1')",
    )
  } else copyFileSync('examples/branch/app.json', join(project, 'app.json'))
  writeFileSync(
    join(project, 'dist/index.html'),
    '<title>Echo service</title><p>Echo ready</p>',
  )
  buildSync({
    stdin: {
      contents: `
      import {createServer} from 'node:http'
      import {WebSocketServer} from 'ws'
      const server=createServer((req,res)=>res.end('API still running'))
      const sockets=new WebSocketServer({server,path:'/api/echo',perMessageDeflate:false,maxPayload:65536})
      sockets.on('connection',(socket,request)=>{
        const headers = request.headers
        if(headers.origin !== 'http://localhost:3000' || headers.host !== 'localhost:3000' ||
          ['authorization','cookie','x-potty-key','sec-websocket-extensions','sec-websocket-protocol'].some(k=>k in headers)) return socket.terminate()
        socket.send(process.platform+' '+process.arch)
        socket.on('message',(data,binary)=>socket.send(data,{binary}))
      })
      server.listen(3000,'127.0.0.1')
    `,
      resolveDir: process.cwd(),
    },
    platform: 'node',
    bundle: true,
    format: 'esm',
    banner: {
      js: "import {createRequire} from 'node:module'; const require=createRequire(import.meta.url)",
    },
    outfile: join(project, 'server/server.mjs'),
  })
  const artifact = packReview(project)
  const sha256 = hash('sha256', artifact)
  writeFileSync(join(host, 'payload.bin'), artifact)
  writeFileSync(join(host, 'index.html'), '<title>Trusted host</title>')
  buildSync({
    stdin: {
      contents: `
      import {createEnvironment} from './packages/session/dist/environment.mjs'
      import {inspectPairing,pairService} from './packages/network/dist/connect.mjs'
      export async function start(disk,sha256,code) {
        const bytes=new Uint8Array(await (await fetch('/payload.bin')).arrayBuffer())
        const app=createEnvironment({disk,artifact:{bytes,sha256}})
        await app.start()
        const [service]=app.services()
        const path=inspectPairing(code).wsPath
        if(path!=='/api/echo') throw Error('Unexpected socket')
        await pairService(code,{signal:app.signal,serve:request=>app.fetchGuest(request,service),
          webSocket:{path,open:(channel,signal)=>app.webSocket(path,[],channel,{service,signal})}})
        window.app=app
      }
    `,
      resolveDir: process.cwd(),
    },
    platform: 'browser',
    format: 'esm',
    bundle: true,
    outfile: join(host, 'client.js'),
  })
  if (workspace) {
    const { buildReviewSite } = await import('../packaging/review-site.mjs')
    const demo = join(root, 'site')
    await buildReviewSite(demo, { demo: true })
    site = await serveReview(demo)
  } else site = await serveReview(root, { local: true })
  reserve.listen(0, '127.0.0.1')
  await once(reserve, 'listening')
  const address = reserve.address()
  assert.ok(address && typeof address === 'object')
  const clientOrigin = 'http://127.0.0.1:' + address.port
  const wsPath = '/api/echo'
  grant = await connect({
    mode: 'connect',
    origin: site.origin,
    clientOrigin,
    port: 0,
    wsPath,
  })
  const plugin = viteReviewProxy({
    origin: clientOrigin,
    port: grant.port,
    key: grant.clientKey!,
    wsPath,
    sameOriginRoutes: [{ method: 'GET', path: '/api/check' }],
  })
  writeFileSync(join(local, 'index.html'), '<title>Trusted frontend</title>')
  vite = await createVite({
    root: local,
    configFile: false,
    envDir: false,
    plugins: [plugin],
  })
  reserve.close()
  await once(reserve, 'close')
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
  const urls: string[] = []
  client.on('websocket', (socket) => urls.push(socket.url()))
  await owner.goto(site.origin)
  const button = (name: string) =>
    owner.getByRole('button', { name, exact: true })
  const errors: string[] = []
  owner.on('pageerror', (error) => errors.push(error.message))
  if (workspace) {
    await button('Open review').click()
    await owner.getByLabel('Review file', { exact: true }).setInputFiles({
      name: 'echo.potty',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(artifact),
    })
    await owner.getByRole('heading', { name: 'echo.potty' }).waitFor()
    await button('Start review').click()
    await owner
      .getByTestId('primary')
      .frameLocator('iframe')
      .frameLocator('iframe')
      .getByText('Echo ready')
      .waitFor({ timeout: 60000 })
    await button('Connect').click()
    const pair = async (value: string) => {
      await button('Local computer').click()
      await owner.getByLabel('Pairing code').fill(value)
      await button('Check pairing').click()
      await owner.getByLabel('Guest service').waitFor()
      assert(!(await owner.locator('body').innerText()).includes(value))
    }
    await pair(grant.code)
    const approve = button('Allow connection')
    assert.ok(await approve.isDisabled())
    const permission = owner.getByRole('checkbox', {
      name: 'Allow WebSocket writes on /api/echo',
      exact: true,
    })
    await permission.check()
    assert.ok(await approve.isEnabled())
    await owner.getByLabel('Guest service').selectOption('other')
    assert.ok(await approve.isDisabled())
    await owner.getByLabel('Guest service').selectOption('api')
    assert.ok(!(await permission.isChecked()))
    await permission.check()
    await button('← All connections').click()
    await pair(grant.code)
    assert.ok(await approve.isDisabled())
    await permission.check()
    outputDirectory()
    mkdirSync('.potty-dev/review', { recursive: true })
    await owner.screenshot({ path: '.potty-dev/review/socket-consent.png' })
    await approve.click()
    await owner.getByText('1 active connection', { exact: true }).waitFor()
  } else
    await owner.evaluate(
      async ({ path, disk, sha256, code }) =>
        (await import(path)).start(disk, sha256, code),
      { path: '/client.js', disk, sha256, code: grant.code },
    )
  await client.goto(clientOrigin)
  // The trusted Potty host itself has a restrictive CSP. Check a foreign
  // origin with no CSP to exercise the proxy's independent Origin check.
  foreign.listen(0, '127.0.0.1')
  await once(foreign, 'listening')
  const other = foreign.address()
  assert.ok(other && typeof other === 'object')
  const visitor = await browser.newPage()
  await visitor.goto('http://127.0.0.1:' + other.port)
  function denied(url: string) {
    return new Promise<boolean>((resolve, reject) => {
      const socket = new WebSocket(url)
      const timer = setTimeout(
        () => reject(Error('WebSocket did not settle')),
        5000,
      )
      socket.onopen = () => {
        clearTimeout(timer)
        socket.close()
        resolve(false)
      }
      socket.onclose = () => {
        clearTimeout(timer)
        resolve(true)
      }
    })
  }
  assert(await client.evaluate(denied, wsPath + '?unexpected=1'))
  assert(
    await visitor.evaluate(
      denied,
      clientOrigin.replace('http:', 'ws:') + wsPath,
    ),
  )
  type Frontend = Window & { socket: WebSocket }
  const result = await client.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        document.cookie = 'fixture=private; SameSite=Strict'
        const socket = new WebSocket('/api/echo')
        ;(window as unknown as Frontend).socket = socket
        const values: string[] = []
        socket.binaryType = 'arraybuffer'
        const timer = setTimeout(
          () => reject(Error('Timed out waiting for echo')),
          20000,
        )
        socket.onerror = () => reject(Error('WebSocket failed'))
        socket.onmessage = ({ data }) => {
          values.push(
            typeof data === 'string'
              ? data
              : [...new Uint8Array(data)].join(','),
          )
          if (values.length === 1) {
            socket.send('live 🌏')
            socket.send(Uint8Array.of(0, 200, 255))
          }
          if (values.length === 3) {
            clearTimeout(timer)
            resolve(values)
          }
        }
      }),
  )
  assert.deepEqual(result, ['linux arm64', 'live 🌏', '0,200,255'])
  assert(urls.includes(clientOrigin.replace('http:', 'ws:') + wsPath))
  for (const secret of [grant.code, grant.clientKey!])
    assert(!urls.some((url) => url.includes(secret)))
  assert.equal(
    await client.evaluate(async () => (await fetch('/api/check')).text()),
    'API still running',
  )
  type Owner = Window & { app: Environment }
  if (workspace) {
    await button('Connect').click()
    await owner.getByText(/2 requests/).waitFor()
    await owner
      .getByRole('button', { name: /^Revoke Primary .*WebSocket \/api\/echo/ })
      .click()
    await button('Close').click()
  } else await owner.evaluate(() => (window as unknown as Owner).app.reset())
  await grant.closed
  await client.waitForFunction(
    () =>
      (window as unknown as Frontend).socket.readyState === WebSocket.CLOSED,
  )
  assert(await client.evaluate(denied, wsPath))
  if (workspace) {
    await button('Stop').click()
    await button('Stop review').click()
    await button('Start review').waitFor()
    assert.equal(owner.workers().length, 0)
  } else await owner.evaluate(() => (window as unknown as Owner).app.dispose())
  assert.deepEqual(errors, [])
  console.log(
    'Verified trusted Vite ' +
      vitePackage.version +
      ', writable browser Linux WebSocket, isolated HTTP, header filtering, origin and query denial and ' +
      (workspace
        ? 'workspace consent and live revocation'
        : 'reset revocation'),
  )
} finally {
  grant?.close()
  await browser?.close()
  await site?.close()
  await vite?.close()
  if (reserve.listening) reserve.close()
  foreign.close()
  foreign.closeAllConnections()
  rmSync(root, { recursive: true, force: true })
}
