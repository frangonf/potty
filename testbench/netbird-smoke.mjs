// Static assets only. No account, host adapter or NetBird service.
import { chromium } from 'playwright-core'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { repo } from '../packaging/portable.mjs'
import assert from 'node:assert/strict'
const profile = mkdtempSync('/tmp/potty-nb-test-')
const files = new Map([['/', '<!doctype html><title>NetBird test</title>']])
const sdk = join(repo, 'packages/session/dist')
for (const name of ['guest.mjs', 'index.mjs'])
  files.set('/' + name, readFileSync(join(sdk, name)))
for (const kind of ['assets', 'fixture']) {
  const path = '/' + kind + '/'
  for (const name of ['netbird.mjs', 'netbird.wasm', 'wasm_exec.mjs'])
    files.set(
      path + name,
      readFileSync(join(repo, 'dist/netbird-' + kind, name)),
    )
  for (const name of ['worker.mjs', 'ghostty.wasm', 'unkernel.wasm'])
    files.set(path + name, readFileSync(join(sdk, 'guest', name)))
}
// Capture the first control-plane dial from the real Go client. Stub the
// WebSocket constructor before importing anything and forbid external I/O.
files.set(
  '/assets/worker.mjs',
  'self.WebSocket=class {constructor(url){console.info("control "+url)} close(){}};\n' +
    files.get('/assets/worker.mjs'),
)
const requests = []
const server = createServer((req, res) => {
  requests.push([req.method, req.url])
  const bytes = files.get(req.url)
  if (!bytes || req.method !== 'GET') return res.writeHead(404).end()
  const type = req.url.endsWith('.mjs')
    ? 'text/javascript'
    : req.url.endsWith('.wasm')
      ? 'application/wasm'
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
  const origin = 'http://127.0.0.1:' + server.address().port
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
  const logs = []
  page.on('console', (m) => {
    logs.push(m.text())
  })
  page.on('pageerror', (e) => logs.push(e.message))
  const netbird = {
    setupKey: '00000000-0000-4000-8000-000000000000',
    managementURL: 'https://control.invalid',
  }
  await page.goto(origin)
  const first = page.waitForEvent('console', {
    predicate: (m) => m.text().startsWith('control '),
    timeout: 20000,
  })
  await page.evaluate(async (netbird) => {
    const { createGuest } = await import('/guest.mjs')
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
    const { createGuest } = await import('/guest.mjs')
    const guest = await createGuest({ assets: '/fixture/', netbird })
    async function run(script) {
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
