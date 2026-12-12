// Local static React workspace. A trusted operator can supply two private guest
// assets. The server never executes the CLI or mounts project files.
import { createServer } from 'node:http'
import { createReadStream, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, extname } from 'node:path'
import { repo } from './portable.mjs'
import { guestOptions } from '../packages/session/options.mjs'

const [image, codex, url, ...hosts] = process.argv.slice(2)
if (!!image !== !!codex) throw Error('Supply both ALPINE_EROFS and CODEX_ARM64')
const port = 5173,
  origin = 'http://127.0.0.1:' + port
const root = join(repo, 'dist/workspace')
const files = new Map()
for (const path of [
  'index.html',
  'workspace.css',
  'workspace.mjs',
  'potty/worker.mjs',
  'potty/ghostty.wasm',
  'potty/unkernel.wasm',
]) {
  const file = join(root, path)
  if (!statSync(file).isFile()) throw Error('Build the workspace first')
  files.set('/' + path, file)
}
const config = { guestOptions: {}, tools: [] }
if (codex) {
  for (const path of [image, codex])
    if (!statSync(path).isFile()) throw Error('Expected regular files')
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(codex)) hash.update(bytes)
  config.guestOptions = {
    distro: '/alpine.erofs',
    memoryMiB: 1024,
    tools: [{ name: 'codex', url: '/codex', sha256: hash.digest('hex') }],
    proxy: url ? { url, hosts } : undefined,
  }
  guestOptions(config.guestOptions, origin)
  config.tools.push({ name: 'Codex', argv: ['/tmp/potty-bin/codex'] })
  files.set('/alpine.erofs', image)
  files.set('/codex', codex)
}
const mime = {
  '.html': 'text/html',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
}
createServer((req, res) => {
  if (
    req.headers.host !== '127.0.0.1:' + port ||
    !['GET', 'HEAD'].includes(req.method)
  )
    return res.writeHead(403).end()
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  const path = req.url.split('?')[0]
  if (path === '/config.mjs')
    return res
      .writeHead(200, { 'Content-Type': 'text/javascript' })
      .end('export const {guestOptions,tools}=' + JSON.stringify(config))
  const file = files.get(path === '/' ? '/index.html' : path)
  if (!file) return res.writeHead(404).end()
  const size = statSync(file, { throwIfNoEntry: false })?.size
  if (!size) return res.writeHead(404).end()
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '')
  const start = range ? Number(range[1]) : 0
  const end = range?.[2] ? Math.min(Number(range[2]), size - 1) : size - 1
  if (start > end) return res.writeHead(416).end()
  if (range)
    res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size)
  res.writeHead(range ? 206 : 200, {
    'Content-Type': mime[extname(file)] || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Content-Length': end - start + 1,
  })
  if (req.method === 'HEAD') return res.end()
  const stream = createReadStream(file, { start, end })
  stream.on('error', () => res.destroy())
  res.on('close', () => stream.destroy())
  stream.pipe(res)
}).listen(port, '127.0.0.1', () => console.log('Potty React workspace', origin))
