import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { extname, join } from 'node:path'

export async function servePreview() {
  const files = new Map()
  for (const name of [
    'index.html',
    'preview.css',
    'preview.mjs',
    'before.bin',
    'after.bin',
    'potty/worker.mjs',
    'potty/unkernel.wasm',
    'potty/ghostty.wasm',
  ]) {
    const type =
      {
        '.html': 'text/html',
        '.mjs': 'text/javascript',
        '.css': 'text/css',
        '.wasm': 'application/wasm',
      }[extname(name)] ?? 'application/octet-stream'
    files.set('/' + name, {
      type,
      bytes: readFileSync(join('dist/preview', name)),
    })
  }
  const server = createServer((req, res) => {
    const file = files.get(req.url === '/' ? '/index.html' : req.url)
    if (!file || req.method !== 'GET') return res.writeHead(404).end()
    res.writeHead(200, {
      'Content-Type': file.type,
      'Cache-Control': 'no-store',
    })
    res.end(file.bytes)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server
}
if (import.meta.main) {
  const server = await servePreview()
  console.log('Open http://127.0.0.1:' + server.address().port)
}
