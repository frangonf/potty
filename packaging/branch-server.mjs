// A local stand-in for two static hosts. The Potty page uses 127.0.0.1 and the
// preview uses localhost, so browsers treat them as different sites.
import { once } from 'node:events'
import { createReadStream, readdirSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, relative, sep } from 'node:path'
import { PREVIEW_CSP, RESERVED } from '../apps/workspace/src/branch-http.ts'

const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
}
const HOST_CSP =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'"

function listing(root) {
  const files = new Map()
  for (const file of readdirSync(root, {
    recursive: true,
    withFileTypes: true,
  }))
    if (file.isFile()) {
      const path = join(file.parentPath, file.name)
      files.set('/' + relative(root, path).split(sep).join('/'), path)
    }
  return files
}

export async function serveBranch(dir = 'dist/branch') {
  async function site(root, name, csp, fill, fallback) {
    const files = listing(root)
    let authority
    const server = createServer((req, res) => {
      const path = URL.parse(req.url, 'http://' + authority)?.pathname
      if (!path || req.headers.host !== authority || req.method !== 'GET')
        return res.writeHead(404).end()
      // An app's own service worker would replace the preview's.
      if (
        req.headers['service-worker'] === 'script' &&
        !path.startsWith(RESERVED)
      )
        return res.writeHead(403).end()
      const file =
        files.get(path.endsWith('/') ? path + 'index.html' : path) ??
        (fallback &&
        req.headers['sec-fetch-mode'] === 'navigate' &&
        !path.startsWith(RESERVED)
          ? files.get('/index.html')
          : undefined)
      if (!file) return res.writeHead(404).end()
      const { size, mtimeMs } = statSync(file)
      const headers = {
        'Content-Type': types[extname(file)] ?? 'application/octet-stream',
        'Content-Security-Policy': csp,
        'Cache-Control': /\.[0-9a-f]{16}\.erofs$/.test(file)
          ? 'max-age=31536000, immutable'
          : 'no-cache',
        ETag: `"${size}-${mtimeMs}"`,
      }
      if (path === RESERVED + 'sw.js') headers['Service-Worker-Allowed'] = '/'
      if (extname(file) === '.html')
        return res.writeHead(200, headers).end(fill(readFileSync(file, 'utf8')))
      if (!req.headers.range && req.headers['if-none-match'] === headers.ETag)
        return res.writeHead(304, headers).end()
      headers['Accept-Ranges'] = 'bytes'
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
      const start = range ? Number(range[1]) : 0
      const end = Math.min(range?.[2] ? Number(range[2]) : size, size - 1)
      if (range && start > end)
        return res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end()
      if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`
      res.writeHead(range ? 206 : 200, {
        ...headers,
        'Content-Length': size ? end - start + 1 : 0,
      })
      if (!size) return res.end()
      const body = createReadStream(file, { start, end })
      res.on('close', () => body.destroy())
      body.on('error', () => res.destroy()).pipe(res)
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    authority = name + ':' + server.address().port
    return { server, origin: 'http://' + authority }
  }
  let host, preview
  const meta = (name, value) => (html) =>
    html.replace(
      `<meta name="${name}" content="" />`,
      () => `<meta name="${name}" content="${value()}" />`,
    )
  host = await site(
    join(dir, 'host'),
    '127.0.0.1',
    HOST_CSP,
    meta('potty-preview', () => preview.origin),
    false,
  )
  preview = await site(
    join(dir, 'preview'),
    'localhost',
    PREVIEW_CSP,
    meta('potty-host', () => host.origin),
    true,
  )
  return {
    host: host.origin,
    preview: preview.origin,
    close() {
      for (const { server } of [host, preview]) {
        server.close()
        server.closeAllConnections()
      }
    },
  }
}

if (import.meta.main) {
  const lab = await serveBranch()
  console.log('Open ' + lab.host)
  process.once('SIGINT', lab.close)
  process.once('SIGTERM', lab.close)
}
