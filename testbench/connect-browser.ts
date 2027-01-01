// A packed SDK consumer running on an isolated Potty origin. The test
// backend and frontend have their own loopback origins. No user ports,
// credentials, VPN, network proxy or project files are used.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type RequestListener, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildSync } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { startConnection } from '../apps/cli/src/connect.ts'
import type {
  ServiceConnection,
  pairService,
} from '../packages/network/src/connect.ts'
import type { createDevProxy } from '../packages/network/src/connect-proxy.ts'

const root = mkdtempSync(join(tmpdir(), 'potty-connect-'))
const env = {
  HOME: root,
  TMPDIR: root,
  PATH: process.env.PATH,
  LANG: 'C.UTF-8',
}

function pack() {
  execFileSync(
    'pnpm',
    ['--filter', '@potty/network', 'pack', '--pack-destination', root],
    {
      env: { ...env, npm_config_offline: 'true' },
    },
  )
  const archive = readdirSync(root).find(
    (file) => file.startsWith('potty-network-') && file.endsWith('.tgz'),
  )
  assert.ok(archive)
  const dest = join(root, 'node_modules/@potty/network')
  mkdirSync(dest, { recursive: true })
  execFileSync(
    'tar',
    ['-xzf', join(root, archive), '--strip-components=1', '-C', dest],
    { env },
  )
  const entry = join(root, 'client.mts')
  writeFileSync(
    entry,
    `
    import { pairService, inspectPairing, type PairingOptions, type ServiceConnection } from '@potty/network/connect'
    export { pairPrivateService, type PrivateServiceOptions } from '@potty/network/private-service'
    export function open(code: string, options?: PairingOptions): Promise<ServiceConnection> {
      const info = inspectPairing(code)
      if (info.origin !== location.origin) throw Error('Wrong origin')
      return pairService(code, options)
    }
  `,
  )
  writeFileSync(
    join(root, 'proxy.mjs'),
    "export {createDevProxy} from '@potty/network/dev-proxy'",
  )
  execFileSync(
    join(process.cwd(), 'node_modules/.bin/tsc'),
    [
      '--strict',
      '--noEmit',
      '--module',
      'nodenext',
      '--target',
      'es2022',
      entry,
    ],
    { cwd: root, env, stdio: 'inherit' },
  )
  return buildSync({
    absWorkingDir: root,
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
  }).outputFiles[0]!.text
}

const servers: Server[] = []
async function site(handler: RequestListener) {
  const server = createServer(handler)
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return 'http://127.0.0.1:' + address.port
}

let browser: Browser | undefined
const grants: Awaited<ReturnType<typeof startConnection>>[] = []
type Host = Window & { link?: ServiceConnection }
try {
  const code = pack()
  const { createDevProxy: mount }: { createDevProxy: typeof createDevProxy } =
    await import(pathToFileURL(join(root, 'proxy.mjs')).href)
  let middleware: ReturnType<typeof createDevProxy> | undefined
  const origin = await site((req, res) => {
    if (req.url === '/client.mjs') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' })
      res.end(code)
    } else {
      res.writeHead(200, {
        'Content-Type': 'text/html',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'self'; connect-src http://127.0.0.1:*",
      })
      res.end('<title>Trusted host</title>')
    }
  })
  const clientOrigin = await site((req, res) => {
    if (middleware) middleware(req, res, () => res.end('Frontend'))
    else res.end('Frontend')
  })
  const local = await site((req, res) => {
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ path: req.url }))
  })
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env,
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  })
  const context = await browser.newContext()
  const host = await context.newPage()
  const client = await context.newPage()
  const rejected = await context.newPage()
  await host.goto(origin)
  await client.goto(clientOrigin)
  await rejected.goto(local)
  const helper = await startConnection({
    mode: 'connect',
    origin,
    clientOrigin,
    port: 0,
  })
  grants.push(helper)
  middleware = mount({
    origin: clientOrigin,
    port: helper.port,
    key: helper.clientKey!,
  })
  const modulePath = '/client.mjs'
  await host.evaluate(
    async ({ code, modulePath }) => {
      const { open }: { open: typeof pairService } = await import(modulePath)
      ;(window as Host).link = await open(code, {
        async serve(request) {
          if (request.headers.has('x-potty-key'))
            throw Error('Credential forwarded')
          return new Response(
            new URL(request.url).pathname + ' ' + (await request.text()),
            { status: 201 },
          )
        },
      })
    },
    { code: helper.code, modulePath },
  )
  const args = { port: helper.port, key: helper.clientKey! }
  async function send({ port, key }: typeof args) {
    try {
      const result = await fetch('http://127.0.0.1:' + port + '/guest', {
        method: 'POST',
        headers: { 'X-Potty-Key': key, 'Content-Type': 'application/json' },
        body: '1234',
      })
      return [result.status, await result.text()]
    } catch {
      return null
    }
  }
  assert.equal(await rejected.evaluate(send, args), null)
  assert.equal(await client.evaluate(send, { ...args, key: 'wrong' }), null)
  assert.deepEqual(
    await client.evaluate(async () => {
      const r = await fetch('/api/notes', {
        method: 'POST',
        headers: { 'X-Potty-Proxy': '1' },
        body: 'local',
      })
      return [r.status, r.headers.has('x-potty-key'), await r.text()]
    }),
    [201, false, '/api/notes local'],
  )
  assert.deepEqual(await client.evaluate(send, args), [201, '/guest 1234'])
  await host.evaluate(() => (window as Host).link!.close())
  await helper.closed
  assert.equal(await client.evaluate(send, args), null)
  const reverse = await startConnection({
    mode: 'share',
    origin,
    port: Number(new URL(local).port),
  })
  grants.push(reverse)
  const path = await host.evaluate(
    async ({ code, modulePath }) => {
      const { open }: { open: typeof pairService } = await import(modulePath)
      const link = ((window as Host).link = await open(code))
      return (
        await link.fetch!(new Request('http://localhost/notes?q=1'))
      ).json()
    },
    { code: reverse.code, modulePath },
  )
  assert.deepEqual(path, { path: '/notes?q=1' })
  reverse.close()
  await host.evaluate(() => (window as Host).link!.closed)
  console.log(
    'Packed SDK with Chromium, both HTTP directions, wrong origin/key and revocation passed',
  )
} finally {
  for (const grant of grants) grant.close()
  await browser?.close()
  for (const server of servers) {
    server.close()
    server.closeAllConnections()
  }
  rmSync(root, { recursive: true, force: true })
}
