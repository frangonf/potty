// Local static React workspace. A trusted operator can supply two private guest
// assets. The server never executes the CLI or mounts project files.
import {
  createGateway,
  openaiResponses,
  codexArgs,
} from '../packages/network/server.mjs'
import { createServer } from 'node:http'
import { createReadStream, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, extname } from 'node:path'
import { repo } from './portable.mjs'
import { guestOptions } from '../packages/session/options.mjs'

const args = process.argv.slice(2)
const paired = args[0] === '--gateway'
if (paired) args.shift()
const [image, codex, url, ...hosts] = args
let gateway
if (
  paired &&
  (!codex ||
    !url ||
    hosts.length ||
    process.stdin.isTTY ||
    !process.stderr.isTTY)
)
  throw Error(
    'Pipe an API key to demo:codex ALPINE_EROFS CODEX_ARM64 MODEL from a private terminal',
  )
if (!!image !== !!codex) throw Error('Supply both ALPINE_EROFS and CODEX_ARM64')
const port = paired ? 5174 : 5173,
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
const config = { guestOptions: {}, tools: [], pairing: false }
if (codex) {
  for (const path of [image, codex])
    if (!statSync(path).isFile()) throw Error('Expected regular files')
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(codex)) hash.update(bytes)
  config.guestOptions = {
    distro: '/alpine.erofs',
    memoryMiB: 1024,
    tools: [{ name: 'codex', url: '/codex', sha256: hash.digest('hex') }],
    proxy: url && !paired ? { url, hosts } : undefined,
  }
  guestOptions(config.guestOptions, origin)
  if (paired) {
    const key = []
    let size = 0
    for await (const part of process.stdin) {
      size += part.length
      if (size > 1026) throw Error('Invalid API key input')
      key.push(part)
    }
    gateway = createGateway({
      origin,
      upstream: openaiResponses({
        apiKey: Buffer.concat(key).toString().trim(),
        model: url,
      }),
    })
    config.pairing = true
  }
  config.tools.push({
    name: 'Codex',
    argv: ['/tmp/potty-bin/codex', ...(paired ? codexArgs(url) : [])],
  })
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
  if (gateway && req.url === gateway.network.endpoint)
    return gateway.handle(req, res)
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
      .end(
        'export const {guestOptions,tools,pairing}=' + JSON.stringify(config),
      )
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
}).listen(port, '127.0.0.1', () => {
  console.log('Potty React workspace', origin)
  if (gateway)
    process.stderr.write(
      'Private pairing token (30 minutes) ' + gateway.network.token + '\n',
    )
})
