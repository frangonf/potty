import { once } from 'node:events'
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { IMAGE_REQUEST } from '../packages/session/src/app-limits.ts'

export async function serveGraphics(directory = 'dist/graphics') {
  const files = new Map([
    ['/index.html', 'text/html'],
    ['/graphics.css', 'text/css'],
    ['/graphics.mjs', 'text/javascript'],
    ['/worker.mjs', 'text/javascript'],
    ['/framebuffer.mjs', 'text/javascript'],
    ['/unkernel.wasm', 'application/wasm'],
    ['/studio', 'application/octet-stream'],
  ])
  if (existsSync(join(directory, 'gtk.erofs')))
    files.set('/gtk.erofs', 'application/octet-stream')
  if (existsSync(join(directory, 'qt.erofs'))) {
    files.set('/qt.erofs', 'application/octet-stream')
    files.set('/Calculator.qml', 'application/octet-stream')
    if (existsSync(join(directory, 'editor')))
      files.set('/editor', 'application/octet-stream')
  }
  const server = createServer((req, res) => {
    const path = req.url === '/' ? '/index.html' : req.url
    if (
      req.headers.host !== authority ||
      req.method !== 'GET' ||
      !files.has(path)
    )
      return res.writeHead(404).end()
    const headers = {
      'Content-Type': files.get(path),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self'; frame-ancestors 'none'; connect-src 'self'; base-uri 'none'",
      'Permissions-Policy': 'camera=(), microphone=(), usb=(), geolocation=()',
    }
    if (path === '/qt.erofs' || path === '/gtk.erofs') {
      const disk = join(directory, path)
      const size = statSync(disk).size
      const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '')
      const start = Number(range?.[1]),
        end = Number(range?.[2])
      if (!range || start > end || end >= size || end - start >= IMAGE_REQUEST)
        return res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end()
      res.writeHead(206, {
        ...headers,
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${size}`,
        'Content-Length': end - start + 1,
      })
      const file = createReadStream(disk, { start, end })
      res.on('close', () => file.destroy())
      file.on('error', () => res.destroy())
      file.pipe(res)
      return
    }
    res.writeHead(200, headers)
    res.end(readFileSync(join(directory, path)))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const authority = '127.0.0.1:' + server.address().port
  return {
    origin: 'http://' + authority,
    async close() {
      server.close()
      server.closeAllConnections()
      await once(server, 'close')
    },
  }
}
if (import.meta.main) {
  const lab = await serveGraphics(process.argv[2])
  console.log('Open ' + lab.origin + ' and choose Start.')
  process.once('SIGINT', () => lab.close())
}
