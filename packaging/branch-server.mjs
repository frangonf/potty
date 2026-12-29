// A local stand-in for two static hosts. The Potty page uses 127.0.0.1 and the
// preview uses localhost, so browsers treat them as different sites.
import { once } from 'node:events'
import { createReadStream, readdirSync, readFileSync, statSync } from 'node:fs'
import { pipeline, Readable } from 'node:stream'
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

/**
 * @param {((path: string) => import('node:stream').Transform)} [shape] Optional test link.
 * @param {((origin: string) => Promise<{url:string, close():Promise<void>}>)} [startRelay] Paired lab only.
 */
export async function serveBranch(dir = 'dist/branch', shape, startRelay) {
  let relay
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
      if (!file || (!fallback && path.endsWith('.br')))
        return res.writeHead(404).end()
      // Only select build-generated variants on the trusted host. Range
      // offsets and validators always refer to the unencoded disk image.
      const variant =
        !fallback && /\.(wasm|mjs)$/.test(file) && files.get(path + '.br')
      const compressed =
        variant &&
        !req.headers.range &&
        req.headers['accept-encoding']?.split(',').some((token) => {
          const match =
            /^br(?:\s*;\s*q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(
              token.trim(),
            )
          return match && Number(match[1] ?? 1) > 0
        })
      const content = compressed ? variant : file
      const { size, mtimeMs } = statSync(content)
      const headers = {
        'Content-Type': types[extname(file)] ?? 'application/octet-stream',
        'Content-Security-Policy': csp,
        'Cache-Control': /\.[0-9a-f]{16}\.erofs$/.test(file)
          ? 'max-age=31536000, immutable'
          : 'no-cache',
        ETag: `"${size}-${mtimeMs}${compressed ? '-br' : ''}"`,
      }
      if (!fallback && relay && path === '/branch-pair-worker.mjs')
        headers['Content-Security-Policy'] = csp.replace(
          "connect-src 'self'",
          `connect-src 'self' ${relay.url} ${relay.url.replace('http:', 'ws:')}`,
        )
      if (variant) headers.Vary = 'Accept-Encoding'
      if (compressed) headers['Content-Encoding'] = 'br'
      if (path === RESERVED + 'sw.js') headers['Service-Worker-Allowed'] = '/'
      // The optional link accounts for both origins and all response bodies.
      function send(body) {
        const streams = shape ? [body, shape(path), res] : [body, res]
        pipeline(streams, () => {}) // A stopped guest can cancel a range.
      }
      if (extname(file) === '.html') {
        res.writeHead(200, headers)
        return send(Readable.from([fill(readFileSync(file, 'utf8'))]))
      }
      if (!req.headers.range && req.headers['if-none-match'] === headers.ETag)
        return res.writeHead(304, headers).end()
      if (!compressed) headers['Accept-Ranges'] = 'bytes'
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
      send(createReadStream(content, { start, end }))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    authority = name + ':' + server.address().port
    return { server, origin: 'http://' + authority }
  }
  let host, preview
  const meta = (html, name, value) =>
    html.replace(
      `<meta name="${name}" content="" />`,
      () => `<meta name="${name}" content="${value}" />`,
    )
  host = await site(
    join(dir, 'host'),
    '127.0.0.1',
    HOST_CSP,
    (html) => {
      const page = meta(html, 'potty-preview', preview.origin)
      return relay ? meta(page, 'potty-relay', relay.url) : page
    },
    false,
  )
  preview = await site(
    join(dir, 'preview'),
    'localhost',
    PREVIEW_CSP,
    (html) => meta(html, 'potty-host', host.origin),
    true,
  )
  function close() {
    for (const { server } of [host, preview]) {
      server.close()
      server.closeAllConnections()
    }
    return relay?.close()
  }
  try {
    if (startRelay) {
      relay = await startRelay(host.origin)
      if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(relay.url))
        throw Error('Expected a loopback relay')
    }
    return {
      host: host.origin,
      preview: preview.origin,
      relay: relay?.url,
      close,
    }
  } catch (error) {
    await close()
    throw error
  }
}

if (import.meta.main) {
  const lab = await serveBranch()
  console.log('Open ' + lab.host)
  process.once('SIGINT', lab.close)
  process.once('SIGTERM', lab.close)
}
