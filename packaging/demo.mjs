// Local React workspace. A trusted operator can supply private guest
// assets. The server never executes the CLI or mounts project files.
import {
  createGateway,
  openaiResponses,
  codexArgs,
} from '../dist/runtime/packages/network/server.mjs'
import { createServer } from 'node:http'
import { createReadStream, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, extname } from 'node:path'
import { repo } from './portable.mjs'
import { guestOptions } from '../dist/runtime/packages/session/options.mjs'
import { once } from 'node:events'

export async function serveDemo({
  image,
  codex,
  model,
  upstream,
  packages = [],
  proxy,
  port = 5173,
  maxRequests,
  internet,
  bind = '127.0.0.1',
  onUpgrade,
  allowPeer,
  ping,
}) {
  if (
    internet &&
    (!image || codex || proxy || upstream || !onUpgrade || !allowPeer)
  )
    throw Error('Expected a standalone internet preview')
  if (bind !== '127.0.0.1' && !internet)
    throw Error('Private demos require loopback')
  if (!internet && !!image !== !!codex)
    throw Error('Supply both ALPINE_EROFS and CODEX_ARM64')
  if (
    (upstream && (!codex || proxy)) ||
    (packages.length && (!upstream || packages.length !== 2))
  )
    throw Error(
      'Use exactly one provider and an optional pair of signed packages',
    )
  let gateway
  const root = join(repo, 'dist/workspace')
  const files = new Map()
  for (const path of [
    'index.html',
    'workspace.css',
    'workspace.mjs',
    ...(!image && !proxy && !internet
      ? ['review.html', 'review.css', 'review.mjs']
      : []),
    'potty/worker.mjs',
    'potty/ghostty.wasm',
    'potty/unkernel.wasm',
  ]) {
    const file = join(root, path)
    if (!statSync(file).isFile()) throw Error('Build the workspace first')
    files.set('/' + path, file)
  }

  const config = { guestOptions: {}, tools: [], pairing: !!upstream }
  async function asset(name, path) {
    if (!statSync(path).isFile()) throw Error('Expected regular files')
    const hash = createHash('sha256')
    for await (const bytes of createReadStream(path)) hash.update(bytes)
    files.set('/' + name, path)
    return { name, url: '/' + name, sha256: hash.digest('hex') }
  }
  if (internet) {
    if (!statSync(image).isFile()) throw Error('Expected a regular image')
    files.set('/alpine.erofs', image)
    config.guestOptions = { distro: '/alpine.erofs', memoryMiB: 768, internet }
  }
  if (codex) {
    if (!statSync(image).isFile()) throw Error('Expected a regular image')
    files.set('/alpine.erofs', image)
    const tools = [await asset('codex', codex)]
    let argv = ['/tmp/potty-bin/codex', ...(upstream ? codexArgs(model) : [])]
    if (packages.length) {
      tools.push(
        await asset('libcap.apk', packages[0]),
        await asset('bubblewrap.apk', packages[1]),
      )
      // Install only in this transient guest. apk verifies each package against
      // the image's signing keys and cannot download dependencies.
      argv = [
        '/bin/sh',
        '-ec',
        'if ! command -v bwrap >/dev/null; then sudo -n /sbin/apk add --no-network /tmp/potty-bin/libcap.apk /tmp/potty-bin/bubblewrap.apk; fi; exec "$@"',
        'codex',
        ...argv,
      ]
    }
    config.guestOptions = {
      distro: '/alpine.erofs',
      memoryMiB: 1024,
      tools,
      proxy,
    }
    guestOptions(config.guestOptions, 'http://127.0.0.1')
    config.tools.push({ name: 'Codex', argv })
  }
  const mime = {
    '.html': 'text/html',
    '.mjs': 'text/javascript',
    '.css': 'text/css',
    '.wasm': 'application/wasm',
  }
  const server = createServer((req, res) => {
    if (gateway && req.url === gateway.network.endpoint)
      return gateway.handle(req, res)
    if (
      (allowPeer && !allowPeer(req.socket.remoteAddress)) ||
      req.headers.host !== bind + ':' + port
    )
      return res.writeHead(403).end()
    if (internet && ping && req.url === '/internet/ping') {
      if (
        req.method !== 'POST' ||
        req.headers.origin !== origin ||
        req.headers['transfer-encoding'] ||
        Number(req.headers['content-length'] ?? 0) !== 0
      )
        return res.writeHead(403).end()
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      return ping(req.headers['x-potty-ping'], controller.signal).then((ok) => {
        if (!res.destroyed)
          res.writeHead(ok ? 204 : 502, { 'Cache-Control': 'no-store' }).end()
      })
    }
    if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(403).end()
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
  })
  server.listen(port, bind)
  await once(server, 'listening')
  port = server.address().port
  const origin = 'http://' + bind + ':' + port
  if (onUpgrade)
    server.on('upgrade', (req, socket, head) => {
      if (allowPeer && !allowPeer(socket.remoteAddress)) return socket.destroy()
      onUpgrade(req, socket, head, origin)
    })
  if (upstream) gateway = createGateway({ origin, upstream, maxRequests })
  return {
    origin,
    gateway,
    argv: config.tools[0]?.argv,
    close() {
      gateway?.close()
      server.close()
      server.closeAllConnections()
    },
  }
}

export async function readKey() {
  if (process.stdin.isTTY)
    throw Error('Provide the API key on stdin via a private pipe')
  const key = []
  let size = 0
  for await (const part of process.stdin) {
    size += part.length
    if (size > 1026) throw Error('Invalid API key input')
    key.push(part)
  }
  return Buffer.concat(key).toString().trim()
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const paired = args[0] === '--gateway'
  if (paired) args.shift()
  const [image, codex, target, ...rest] = args
  let opts = {}
  if (paired) {
    if (!process.stderr.isTTY || !target)
      throw Error(
        'Run demo:codex ALPINE_EROFS CODEX_ARM64 MODEL [LIBCAP_APK BWRAP_APK] in a private terminal',
      )
    opts = {
      port: 5174,
      model: target,
      packages: rest,
      upstream: openaiResponses({ apiKey: await readKey(), model: target }),
    }
  } else if (target) opts.proxy = { url: target, hosts: rest }
  const { origin, gateway, close } = await serveDemo({ image, codex, ...opts })
  process.once('SIGINT', () => {
    close()
    if (gateway) console.log('Gateway totals', gateway.stats())
  })
  console.log('Potty React workspace', origin)
  if (gateway)
    process.stderr.write(
      'Private pairing token (30 minutes) ' + gateway.network.token + '\n',
    )
}
