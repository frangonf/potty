// Isolate Chromium recording from terminal rendering. The page has no app
// scripts. Each request reads the same fixed body from a loopback server.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { profileBrowser } from './browser-memory.ts'
import { createFixture } from './fixture.mjs'
import { countResponses, diagnosticBrowser } from './soak-browser.ts'

const mode = process.argv[2]
assert(
  process.argv.length === 3 &&
    (mode === 'default' || mode === 'bounded' || mode === 'off'),
  'Usage: node testbench/recording-control.ts default|bounded|off',
)
const { directory } = createFixture(
  fileURLToPath(new URL('../', import.meta.url)),
)
const body = 'a'.repeat(1024)
let requests = 0
const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  // The diagnostic launcher identifies the page from its first /list reply.
  if (req.method === 'GET' && req.url === '/list')
    return res
      .writeHead(200, { 'Content-Type': 'text/html' })
      .end('<!doctype html>')
  if (req.method !== 'POST' || req.url !== '/next')
    return res.writeHead(404).end()
  requests++
  res.writeHead(200, { 'Content-Type': 'text/plain' }).end(body)
})
let diagnostic: Awaited<ReturnType<typeof diagnosticBrowser>> | undefined
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  diagnostic = await diagnosticBrowser(mode, directory, {
    HOME: join(directory, 'home'),
    TMPDIR: join(directory, 'tmp'),
    PATH: '/usr/bin:/bin',
    LANG: 'C.UTF-8',
  })
  const { browser } = diagnostic
  const root = await browser.newBrowserCDPSession()
  const page = await browser.newPage()
  const probe = await page.context().newCDPSession(page)
  const deadline = setTimeout(() => void page.close().catch(() => {}), 180000)
  try {
    await page.goto('http://127.0.0.1:' + address.port + '/list')
    await diagnostic.begin()
    const counter = await countResponses(page)
    const samples = []
    let total = 0
    // Warm up before the first measurement. Profile with explicit collection
    // to separate retained renderer RSS from transient page allocations.
    for (const n of [1024, 8192, 8192]) {
      await page.evaluate(
        async ({ n, size }) => {
          for (let i = 0; i < n; i++) {
            const response = await fetch('/next', { method: 'POST' })
            if (
              !response.ok ||
              (await response.arrayBuffer()).byteLength !== size
            )
              throw Error('Missing control response')
          }
        },
        { n, size: body.length },
      )
      total += n
      const { after } = await profileBrowser(root, probe)
      samples.push({
        requests: total,
        rendererKiB: after.chromiumKiB.renderer,
        usedHeapBytes: after.heapBytes.usedSize,
      })
    }
    diagnostic.verify()
    const responses = await counter.evaluate((read) => read())
    assert.equal(requests, total)
    assert.deepEqual(responses, {
      next: total,
      list: 0,
      send: 0,
      encodedBytes: total * body.length,
    })
    console.log(
      JSON.stringify({ mode, chromium: browser.version(), responses, samples }),
    )
  } finally {
    clearTimeout(deadline)
  }
} finally {
  server.close()
  server.closeAllConnections()
  await diagnostic?.close()
}
