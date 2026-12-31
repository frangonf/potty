import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

// Only the lab gets a local relay. A static deployment supplies its own URL.
// Tests can put a slower link in front of the relay.
export async function serveIroh(link = async (url) => url) {
  const files = new Map([
    ['/index.html', 'text/html'],
    ['/iroh.mjs', 'text/javascript'],
    ['/iroh.css', 'text/css'],
    ['/potty/worker.mjs', 'text/javascript'],
    ['/potty/unkernel.wasm', 'application/wasm'],
    ['/potty/ghostty.wasm', 'application/wasm'],
    ['/potty/iroh.js', 'text/javascript'],
    ['/potty/iroh_bg.wasm', 'application/wasm'],
  ])
  let relay
  const server = createServer((req, res) => {
    const path = req.url === '/' ? '/index.html' : req.url
    if (
      !relay ||
      req.headers.host !== new URL(origin).host ||
      req.method !== 'GET' ||
      !files.has(path)
    )
      return res.writeHead(404).end()
    const bytes = readFileSync(join('dist/iroh', path))
    res.writeHead(200, {
      'Content-Type': files.get(path),
      'Cache-Control': 'no-store',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; connect-src 'self' " +
        relay +
        ' ' +
        relay.replace('http:', 'ws:'),
    })
    res.end(
      path === '/index.html'
        ? bytes
            .toString()
            .replace('id="relay"', `id="relay" readonly value="${relay}"`)
        : bytes,
    )
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const origin = 'http://127.0.0.1:' + server.address().port
  let lab
  async function close() {
    server.close()
    await lab?.close()
  }
  try {
    lab = await startRelay(origin)
    relay = await link(lab.url)
    return { origin, relay, close }
  } catch (error) {
    await close()
    throw error
  }
}

/** One local relay bound to its trusted page's exact origin. */
export async function startRelay(origin) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    throw Error('Expected a loopback host')
  const child = spawn('examples/iroh/target/debug/potty-iroh-relay', [origin], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: {},
  })
  const finished = once(child, 'close')
  async function close() {
    child.stdin.end()
    await finished
  }
  try {
    const lines = createInterface({ input: child.stdout })
    const [url] = await Promise.race([
      once(lines, 'line'),
      finished.then(() => {
        throw Error('Iroh relay did not start')
      }),
    ])
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url))
      throw Error('Unexpected relay address')
    return { url, close }
  } catch (error) {
    await close()
    throw error
  }
}

if (import.meta.main) {
  const lab = await serveIroh()
  console.log('Open two tabs at ' + lab.origin)
  process.once('SIGINT', lab.close)
  process.once('SIGTERM', lab.close)
}
