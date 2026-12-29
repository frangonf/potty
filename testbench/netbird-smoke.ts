// Static assets only. No account, host adapter or NetBird service.
import { chromium } from 'playwright-core'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { repo } from '../packaging/portable.mjs'
import assert from 'node:assert/strict'
import type {
  NetbirdOptions,
  NetbirdStatus,
} from '../packages/netbird/dist/index.mjs'
type SDK = typeof import('../packages/netbird/dist/index.mjs') &
  Partial<typeof import('../packages/unkernel-netbird/dist/index.mjs')>
type Guest = typeof import('../packages/session/dist/guest.mjs')
const profile = mkdtempSync('/tmp/potty-nb-test-')
const files = new Map<string, string | Buffer>([
  ['/', '<!doctype html><title>NetBird test</title>'],
])
const consumer = process.argv[2] === '--consumer' ? process.argv[3] : null
const packages = consumer
  ? join(consumer, 'node_modules/@potty')
  : join(repo, 'packages')
const sdk = join(packages, 'session/dist')
for (const name of ['guest.mjs', 'index.mjs'])
  files.set('/' + name, readFileSync(join(sdk, name)))
for (const name of [
  'index',
  'network',
  'options',
  'errors',
  'driver',
  'replies',
  'identity',
])
  files.set(
    '/sdk/' + name + '.mjs',
    readFileSync(join(packages, 'netbird/dist', name + '.mjs')),
  )
if (consumer)
  files.set('/sdk/index.mjs', readFileSync(join(consumer, 'consumer.mjs')))
for (const kind of ['assets', 'fixture']) {
  const path = '/' + kind + '/'
  for (const name of [
    'netbird.mjs',
    'netbird-worker.mjs',
    'netbird.wasm',
    'wasm_exec.mjs',
  ])
    files.set(
      path + name,
      readFileSync(
        kind === 'assets'
          ? join(packages, 'netbird/dist', name)
          : join(repo, 'dist/netbird-fixture', name),
      ),
    )
  for (const name of ['worker.mjs', 'ghostty.wasm', 'unkernel.wasm'])
    files.set(path + name, readFileSync(join(sdk, 'guest', name)))
}
// Capture the first control-plane dial from the real Go client. Stub the
// WebSocket constructor before importing anything and forbid external I/O.
files.set(
  '/assets/netbird-worker.mjs',
  'self.WebSocket=class {constructor(url){console.info("control "+url)} close(){}};\n' +
    files.get('/assets/netbird-worker.mjs')!,
)
// Exercise shutdown failures with the packaged worker and real browser
// storage. Only the Go bridge is substituted on these fixture paths.
for (const [mode, body] of Object.entries({
  rejected: "throw 'NB_REJECTED'",
  unsaved: "return {identity: async () => '', stop: async () => true}",
  failedStop: 'return {stop: async () => false}',
  thrownStop: 'return {stop: async () => { throw Error() }}',
})) {
  files.set(
    '/' + mode + '/netbird-worker.mjs',
    files.get('/fixture/netbird-worker.mjs')!,
  )
  files.set(
    '/' + mode + '/netbird.mjs',
    'export async function join(){' + body + '}',
  )
}
const workspace = process.argv.includes('--workspace')
if (workspace) {
  for (const name of [
    'index.html',
    'workspace.mjs',
    'config.mjs',
    'workspace.css',
    'potty/worker.mjs',
    'potty/unkernel.wasm',
    'potty/ghostty.wasm',
    'potty/netbird.mjs',
    'potty/netbird-worker.mjs',
    'potty/netbird.wasm',
    'potty/wasm_exec.mjs',
  ]) {
    const content = readFileSync(join(repo, 'dist/netbird', name))
    files.set('/demo/' + name, content)
    if (name.startsWith('potty/'))
      assert.deepEqual(
        content,
        readFileSync(
          join(
            repo,
            'dist',
            name.startsWith('potty/netbird') || name.endsWith('wasm_exec.mjs')
              ? 'netbird-assets'
              : '../packages/session/dist/guest',
            name.slice(6),
          ),
        ),
      )
  }
  files.set(
    '/demo/potty/netbird-worker.mjs',
    files.get('/assets/netbird-worker.mjs')!,
  )
}
const requests: [string, string][] = []
const server = createServer((req, res) => {
  // Full Chrome asks for this on its own. It is not a request by the page.
  if (req.url === '/favicon.ico') return res.writeHead(404).end()
  if (!req.url || !req.method) return res.writeHead(400).end()
  requests.push([req.method, req.url])
  const bytes = files.get(req.url)
  if (!bytes || req.method !== 'GET') return res.writeHead(404).end()
  const type = req.url.endsWith('.mjs')
    ? 'text/javascript'
    : req.url.endsWith('.wasm')
      ? 'application/wasm'
      : req.url.endsWith('.css')
        ? 'text/css'
        : 'text/html'
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Security-Policy': "connect-src 'self'",
  })
  res.end(bytes)
})
let browser
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin =
    'http://127.0.0.1:' +
    (server.address() as import('node:net').AddressInfo).port
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: {
      HOME: profile,
      TMPDIR: profile,
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
    },
    args: ['--no-proxy-server'],
  })
  const page = await browser.newPage()
  const logs: string[] = []
  page.on('console', (m) => {
    logs.push(m.text())
  })
  page.on('pageerror', (e) => logs.push(e.message))
  const netbird = {
    setupKey: '00000000-0000-4000-8000-000000000000',
    managementURL: 'https://control.invalid',
  }
  await page.goto(origin)
  await page.evaluate(async (netbird) => {
    const { createNetbird, netbirdBackend }: SDK = await import(
      new URL('/sdk/index.mjs', location.href).href
    )
    const peer = createNetbird({
      assets: '/fixture/',
      ...netbird,
      signal: AbortSignal.timeout(15000),
    })
    const first = Promise.withResolvers<NetbirdStatus | null>()
    const off = peer.onStatus(first.resolve)
    await Promise.all([peer.connect(), peer.connect()])
    try {
      if ((await first.promise)?.ip !== '100.99.0.1')
        throw Error('Missing SDK status')
      off()
      if (netbirdBackend) {
        const backend = netbirdBackend(peer)
        if ((await backend.lookup('shell.potty.test'))[0] !== '100.99.0.2')
          throw Error('Packed DNS failed')
        await backend.close()
      }
      const socket = await peer.dial({ host: 'shell.potty.test', port: 8080 })
      await socket.write(
        new TextEncoder().encode(
          'GET / HTTP/1.0\r\nHost: shell.potty.test\r\n\r\n',
        ),
      )
      let body = ''
      for (;;) {
        const bytes = await socket.read()
        if (!bytes) break
        body += new TextDecoder().decode(bytes)
      }
      socket.close()
      if (!body.includes('private-net-ok')) throw Error('SDK connection lost')
    } finally {
      await peer.close()
    }
  }, netbird)
  assert.ok(!requests.some(([, path]) => /ghostty|unkernel/.test(path)))
  await page.evaluate(async (netbird) => {
    const { createNetbird, forgetIdentity }: SDK = await import(
      new URL('/sdk/index.mjs', location.href).href
    )
    const identity = { name: 'fixture', passphrase: 'fixture only password' }
    const saved = {
      assets: '/fixture/',
      managementURL: netbird.managementURL,
      identity,
    }
    const make = (opts?: Partial<NetbirdOptions>) =>
      createNetbird({ ...saved, ...opts })
    const deny = async (action: () => Promise<unknown>) => {
      try {
        await action()
      } catch (e) {
        if (e instanceof Error && 'code' in e && e.code === 'IDENTITY') return
        throw e
      }
      throw Error('Expected saved identity protection')
    }
    const erase = () =>
      forgetIdentity({
        name: identity.name,
        managementURL: netbird.managementURL,
      })
    const first = make({ setupKey: netbird.setupKey })
    await first.connect()
    await deny(() => make().connect())
    await deny(erase)
    await first.close()
    await deny(() =>
      make({
        identity: { ...identity, passphrase: 'incorrect phrase' },
      }).connect(),
    )
    await deny(() => make({ managementURL: 'https://other.invalid' }).connect())
    await deny(() => make({ setupKey: netbird.setupKey }).connect())
    const terminate = Worker.prototype.terminate
    // A failed join should release a saved identity before surfacing the
    // error. The same applies to a failed initial save after a clean stop.
    for (const mode of ['rejected', 'unsaved']) {
      const name = mode === 'unsaved' ? 'new' : identity.name
      const terminating: Worker[] = []
      Worker.prototype.terminate = function () {
        terminating.push(this)
      }
      try {
        const failed = make({
          assets: '/' + mode + '/',
          identity: { ...identity, name },
          ...(mode === 'unsaved' ? { setupKey: netbird.setupKey } : {}),
        })
        await failed.connect().then(
          () => {
            throw Error('Expected failed enrollment')
          },
          (error) => {
            if (error.code !== (mode === 'unsaved' ? 'IDENTITY' : 'REJECTED'))
              throw error
          },
        )
        if (terminating.length !== 1)
          throw Error('Expected failed peer shutdown')
        Worker.prototype.terminate = terminate
        if (mode === 'unsaved')
          await forgetIdentity({ name, managementURL: netbird.managementURL })
        else {
          const retry = make()
          await retry.connect()
          await retry.close()
        }
      } finally {
        Worker.prototype.terminate = terminate
        for (const worker of terminating) worker.terminate()
      }
    }
    for (const mode of ['failedStop', 'thrownStop']) {
      const bad = make({ assets: '/' + mode + '/' })
      await bad.connect()
      const terminating = Promise.withResolvers<Worker>()
      Worker.prototype.terminate = function () {
        terminating.resolve(this)
      }
      try {
        let finished = false
        const closing = bad.close().then(() => {
          finished = true
        })
        const worker = await Promise.race([
          terminating.promise,
          closing.then(() => {
            throw Error('Missing forced shutdown')
          }),
        ])
        try {
          await deny(erase)
          if (finished) throw Error('Close finished before forced shutdown')
        } finally {
          terminate.call(worker)
        }
        await closing
      } finally {
        Worker.prototype.terminate = terminate
      }
    }
    const restored = make()
    await restored.connect()
    // Keep the worker alive until erase completes. A successful close
    // must release the lease without relying on asynchronous termination.
    const stop = Worker.prototype.terminate
    const closing: Worker[] = []
    Worker.prototype.terminate = function () {
      closing.push(this)
    }
    try {
      await restored.close()
      if (closing.length !== 1) throw Error('Expected one peer shutdown')
      await erase()
    } finally {
      Worker.prototype.terminate = stop
      for (const worker of closing) worker.terminate()
    }
    await deny(() => make().connect())
  }, netbird)
  const first = page.waitForEvent('console', {
    predicate: (m) => m.text().startsWith('control '),
    timeout: 20000,
  })
  await page.evaluate(async (netbird) => {
    const { createGuest }: Guest = await import(
      new URL('/guest.mjs', location.href).href
    )
    void createGuest({ assets: '/assets/', netbird }).catch((e) =>
      console.warn(e.message),
    )
  }, netbird)
  assert.match(
    (await first).text(),
    /^control wss:\/\/control\.invalid(:443)?\/ws-proxy\/management$/,
  )
  await page.reload()
  const results = await page.evaluate(async (netbird) => {
    const { createGuest }: Guest = await import(
      new URL('/guest.mjs', location.href).href
    )
    const guest = await createGuest({ assets: '/fixture/', netbird })
    async function run(script: string) {
      const end = Promise.withResolvers()
      await guest.create(
        (event) => {
          if (event.type === 'exit') end.resolve(event.exitCode)
          if (event.type === 'error') end.reject(Error(event.message))
        },
        { argv: ['/bin/sh', '-c', script] },
      )
      return Promise.race([
        end.promise,
        new Promise((_, reject) =>
          setTimeout(() => reject(Error('Guest timed out')), 12000),
        ),
      ])
    }
    try {
      return {
        http: await run(
          'reply=$(busybox wget -q -T 6 -O - http://shell.potty.test:8080/) && test "$reply" = private-net-ok',
        ),
        ping: await run('ping -c 1 -W 3 100.99.0.2'),
        udp: await run(
          'test "$(echo hello | busybox nc -u -w 2 100.99.0.2 9090)" = hello',
        ),
        denied: await run('! busybox wget -T 2 -O - http://public.invalid/'),
      }
    } finally {
      await guest.dispose()
    }
  }, netbird)
  assert.deepEqual(results, { http: 0, ping: 0, udp: 0, denied: 0 })
  if (workspace) {
    const button = (name: string) =>
      page.getByRole('button', { name, exact: true })
    const key = page.getByLabel('One-off setup key')
    const joinNetwork = async () => {
      await page.getByLabel('Management URL').fill(netbird.managementURL)
      await key.fill(netbird.setupKey)
      await button('Join network').click()
    }
    const display = (text: string | RegExp) =>
      page
        .locator('pre')
        .filter({ hasText: text })
        .waitFor({ state: 'attached' })
    await page.route('http://insecure.invalid/**', (route) => {
      const path = new URL(route.request().url()).pathname
      const body = files.get(path)
      return body
        ? route.fulfill({
            body,
            contentType: path.endsWith('mjs')
              ? 'text/javascript'
              : path.endsWith('.css')
                ? 'text/css'
                : 'text/html',
          })
        : route.abort()
    })
    await page.goto('http://insecure.invalid/demo/index.html')
    await page.getByText(/HTTPS or localhost/).waitFor()
    assert.equal(await key.count(), 0)
    await page.goto(origin + '/demo/index.html')
    await key.waitFor()
    assert.equal(await key.getAttribute('type'), 'password')
    assert.ok(!requests.some(([, path]) => path.startsWith('/demo/potty/')))
    const imagePath = '/demo/potty/alpine.erofs'
    const image = readFileSync(join(repo, 'dist/netbird/potty/alpine.erofs'))
    files.set(imagePath, image.subarray(0, 512))
    const offsetBeforeImage = requests.length
    await page.getByLabel('Use NetBird exit node').check()
    await joinNetwork()
    await page.getByText('Guest image digest mismatch').waitFor()
    assert.equal(await key.inputValue(), '')
    assert.ok(
      requests.slice(offsetBeforeImage).some(([, url]) => url === imagePath),
    )
    assert.ok(
      !requests
        .slice(offsetBeforeImage)
        .some(([, url]) => url.endsWith('netbird.wasm')),
    )
    files.set(imagePath, image)
    assert.equal(
      await page.getByLabel('Use NetBird exit node').isChecked(),
      false,
    )
    const beforePrivate = requests.length
    const control = page.waitForEvent('console', {
      predicate: (m) => m.text().startsWith('control '),
    })
    await joinNetwork()
    assert.match(
      (await control).text(),
      /^control wss:\/\/control\.invalid(:443)?\/ws-proxy\/management$/,
    )
    assert.equal(await key.inputValue(), '')
    await button('Cancel').click()
    await button('Join network').waitFor()
    for (const name of [
      'netbird.mjs',
      'netbird-worker.mjs',
      'netbird.wasm',
      'wasm_exec.mjs',
    ])
      files.set('/demo/potty/' + name, files.get('/fixture/' + name)!)
    await page.reload()
    await joinNetwork()
    await display('potty$')
    const panel = page.getByRole('region', { name: 'NetBird status' })
    await panel.getByText(/100\.99\.0\.1/).waitFor()
    await panel.getByText('guest.potty.test').waitFor()
    await page.locator('textarea').focus()
    await page.keyboard.type(
      'busybox wget -q -O - http://shell.potty.test:8080/',
      { delay: 10 },
    )
    await page.keyboard.press('Enter')
    await display('private-net-ok')
    await button('＋ New shell').click()
    await page.locator('nav button').nth(1).waitFor()
    page.once('dialog', (d) => d.accept())
    await button('Disconnect').click()
    await key.waitFor()
    assert.equal(await key.inputValue(), '')
    assert.deepEqual(
      await page.evaluate(() => [localStorage.length, sessionStorage.length]),
      [0, 0],
    )
    const offset = requests.length
    await button('Start offline').click()
    await display('potty$')
    assert.equal(await panel.count(), 0)
    assert.ok(
      !requests.slice(offset).some(([, url]) => url.includes('netbird')),
    )
    assert.ok(
      !requests.slice(beforePrivate).some(([, url]) => url === imagePath),
    )
    console.log(
      'NetBird static subpath, image rejection before enrollment, secure entry, cancellation, private HTTP, two shells, disconnect and offline boot passed',
    )
  }
  assert.ok(!JSON.stringify([requests, logs]).includes(netbird.setupKey))
  assert.ok(
    requests.every(([method, path]) => method === 'GET' && files.has(path)),
  )
  console.log(
    'NetBird control dial intercepted, guest private HTTP, DNS, UDP and ICMP passed',
  )
} finally {
  await browser?.close()
  server.close()
  rmSync(profile, { recursive: true, force: true })
}
