// Development server for a static SDK host and disposable preview sites.
// No host shell, repository access, upload endpoint or service proxy.
import { hash } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readdirSync, readFileSync, createReadStream, statSync } from 'node:fs'
import { join, extname } from 'node:path'
import { pipeline } from 'node:stream'
import { sitePolicy } from './review-policy.mjs'
import { acceptsBrotli, precompressible } from './review-compression.mjs'

const types = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.html': 'text/html; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain',
}
export async function serveReview(directory, options = {}) {
  const files = new Map()
  for (const area of ['host', 'preview']) {
    const base = join(directory, area)
    for (const entry of readdirSync(base, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (entry.isDirectory()) continue
      if (!entry.isFile()) throw Error('Use regular site files only')
      const file = join(entry.parentPath, entry.name)
      files.set(area + file.slice(base.length), file)
    }
  }
  let origin, port, policy, relay
  const config = files.has('host/config.json')
    ? JSON.parse(readFileSync(files.get('host/config.json'), 'utf8'))
    : {}
  const allowed = new Set([
    '/__potty/index.html',
    '/__potty/entry.js',
    '/__potty/shell.js',
    '/__potty/ws.js',
    '/potty-sw.js',
  ])
  const server = createServer((req, res) => {
    if (!policy) return res.writeHead(503).end()
    const preview =
      /^[a-f0-9-]{36}\.localhost$/.test(
        (req.headers.host ?? '').split(':')[0],
      ) && req.headers.host?.endsWith(':' + port)
    const area = preview ? 'preview' : 'host'
    const parsed = URL.parse(req.url ?? '', origin)
    if (
      !parsed ||
      parsed.origin !== origin ||
      (!preview && req.headers.host !== '127.0.0.1:' + port) ||
      !['GET', 'HEAD'].includes(req.method)
    )
      return res.writeHead(404).end()
    const path =
      parsed.pathname + (parsed.pathname.endsWith('/') ? 'index.html' : '')
    const worker = req.headers['service-worker'] === 'script'
    if (worker && (!preview || path !== '/potty-sw.js'))
      return res.writeHead(403).end()
    if (preview && !allowed.has(path)) return res.writeHead(404).end()
    const original = files.get(area + path)
    if (!original || path.endsWith('.br')) return res.writeHead(404).end()
    const vary =
      !preview && precompressible(path) && files.has(area + path + '.br')
    const compressed =
      vary &&
      !req.headers.range &&
      acceptsBrotli(req.headers['accept-encoding'])
    const file = compressed ? original + '.br' : original
    const { size } = statSync(file)
    const headers = {
      'Content-Type': types[extname(path)] ?? 'application/octet-stream',
      ...policy[area],
      'Cache-Control': path.startsWith('/reviews/')
        ? 'private, no-store'
        : 'no-cache',
    }
    if (vary) headers.Vary = 'Accept-Encoding'
    if (compressed) headers['Content-Encoding'] = 'br'
    // Revalidate public executable bytes on every navigation. The same
    // path can point to a different build after a demo is reinstalled.
    if (
      !preview &&
      !path.startsWith('/reviews/') &&
      !req.headers.range &&
      ['.css', '.js', '.mjs'].includes(extname(path))
    ) {
      headers.ETag = '"' + hash('sha256', readFileSync(file)) + '"'
      if (req.headers['if-none-match'] === headers.ETag)
        return res.writeHead(304, headers).end()
    }
    if (
      !compressed &&
      ((preview && ['.html', '.js'].includes(extname(file))) ||
        (!preview && path === '/config.json'))
    ) {
      const response = readFileSync(file, 'utf8')
        .replaceAll('https://owner.invalid', origin)
        .replaceAll(
          'https://relay.invalid',
          relay?.url ?? 'https://relay.invalid',
        )
        .replaceAll(
          'https://{slot}.preview.invalid',
          'http://{slot}.localhost:' + port,
        )
      res.writeHead(200, headers)
      return res.end(response)
    }
    const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '')
    const start = match ? Number(match[1]) : 0
    const end = match?.[2] ? Math.min(size - 1, Number(match[2])) : size - 1
    if (req.headers.range && (!match || start > end))
      return res.writeHead(416, { 'Content-Range': 'bytes */' + size }).end()
    if (match)
      headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size
    headers['Accept-Ranges'] = 'bytes'
    headers['Content-Length'] = end - start + 1
    res.writeHead(match ? 206 : 200, headers)
    if (req.method === 'HEAD' || !size) return res.end()
    const stream = createReadStream(file, { start, end })
    if (options.shape) pipeline(stream, options.shape(path), res, () => {})
    else pipeline(stream, res, () => {})
  })
  server.listen(options.port ?? 0, '127.0.0.1')
  await once(server, 'listening')
  port = server.address().port
  origin = 'http://127.0.0.1:' + port
  let closing
  function close() {
    return (closing ??= (async () => {
      const finished = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await Promise.all([finished, relay?.close()])
    })())
  }
  try {
    if (config.relay === 'https://relay.invalid') {
      const { startRelay } = await import('./iroh-server.mjs')
      relay = await startRelay(origin)
    }
    policy = sitePolicy({
      origin,
      preview: 'http://{slot}.localhost:' + port,
      local: options.local === true || config.local === true,
      relay: relay?.url,
    })
    return { origin, close }
  } catch (error) {
    await close()
    throw error
  }
}
if (import.meta.main) {
  const lab = await serveReview('dist/review')
  console.log('Open ' + lab.origin)
  process.once('SIGINT', lab.close)
  process.once('SIGTERM', lab.close)
}
