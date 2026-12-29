import { build } from 'esbuild'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { parseExample } from './document.ts'

const local = (file: string) => new URL(file, import.meta.url)

export async function serveExample() {
  const sample = await readFile(local('queue.md'), 'utf8')
  parseExample(sample)
  const bundle = await build({
    entryPoints: [fileURLToPath(local('viewer.ts'))],
    format: 'esm',
    bundle: true,
    write: false,
    define: {
      SAMPLE_DOCUMENT: JSON.stringify(sample),
    },
  })
  // No static root, uploads or gateway. Only the reader and its pinned assets.
  const guest = '../../packages/session/dist/guest/'
  const files = new Map<string, [string, Uint8Array]>([
    ['/', ['text/html; charset=utf-8', await readFile(local('index.html'))]],
    ['/markdown.css', ['text/css', await readFile(local('markdown.css'))]],
    ['/viewer.mjs', ['text/javascript', bundle.outputFiles[0]!.contents]],
    [
      '/potty/worker.mjs',
      ['text/javascript', await readFile(local(guest + 'worker.mjs'))],
    ],
    [
      '/potty/unkernel.wasm',
      ['application/wasm', await readFile(local(guest + 'unkernel.wasm'))],
    ],
  ])
  const server = createServer((req, res) => {
    const file = files.get(req.url ?? '')
    if (!file || req.method !== 'GET' || req.headers.host !== authority)
      return res.writeHead(404).end()
    const worker = req.url === '/potty/worker.mjs'
    res.writeHead(200, {
      'Content-Type': file[0],
      'Cache-Control': 'no-store',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': worker
        ? "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'"
        : "default-src 'none'; script-src 'self'; style-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    })
    res.end(file[1])
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string')
    throw Error('Could not bind to loopback.')
  const authority = '127.0.0.1:' + address.port
  return {
    origin: 'http://' + authority,
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}

if (import.meta.main) {
  const demo = await serveExample()
  console.log('Open the Markdown example at ' + demo.origin)
  process.once('SIGINT', demo.close)
}
