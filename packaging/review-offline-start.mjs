// Standalone Node launcher. The trusted build pins the full inventory.
// Neither a URL nor a command line option is ever used as a file path.
import { createHash, hash } from 'node:crypto'
import { once } from 'node:events'
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, resolve } from 'node:path'

const expected = '@@POTTY_MANIFEST_SHA256@@'
const root = import.meta.dirname
const MiB = 1024 * 1024
const digest = (bytes) => hash('sha256', bytes)
function requireKit(valid) {
  if (!valid) throw Error('Invalid offline kit')
}
function open(name, limit) {
  const file = join(root, name)
  requireKit(lstatSync(file).isFile())
  const fd = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  const stat = fstatSync(fd)
  requireKit(
    stat.isFile() && stat.nlink === 1 && stat.size > 0 && stat.size <= limit,
  )
  return { fd, size: stat.size }
}
function read(fd, offset, size) {
  const bytes = Buffer.alloc(size)
  let pos = 0
  while (pos < size) {
    const count = readSync(fd, bytes, pos, size - pos, offset + pos)
    requireKit(count > 0)
    pos += count
  }
  return bytes
}

// Hold verified executable assets in memory. Keep the disk images on one
// open descriptor and recheck each allowed block before sending it.
function verify() {
  requireKit(resolve(process.argv[1]) === join(root, 'start.mjs'))
  requireKit(
    readdirSync(root).sort().join('/') === 'assets.bin/manifest.json/start.mjs',
  )
  closeSync(open('start.mjs', MiB).fd)
  const metadata = open('manifest.json', MiB)
  const manifest = read(metadata.fd, 0, metadata.size)
  closeSync(metadata.fd)
  requireKit(digest(manifest) === expected)
  const { version, headers, files, images } = JSON.parse(manifest)
  requireKit(version === 1 && files.length <= 512)
  const pack = open('assets.bin', 512 * MiB)
  const assets = new Map()
  let at = 0,
    memory = 0
  for (const { name, offset, bytes, sha256 } of files) {
    requireKit(
      offset === at &&
        Number.isSafeInteger(bytes) &&
        bytes > 0 &&
        bytes <= pack.size - at &&
        !assets.has(name),
    )
    at += bytes
    if (name.endsWith('.erofs')) {
      const checksum = createHash('sha256')
      for (let pos = 0; pos < bytes; pos += MiB)
        checksum.update(read(pack.fd, offset + pos, Math.min(MiB, bytes - pos)))
      requireKit(checksum.digest('hex') === sha256)
      assets.set(name, { offset, bytes, sha256, ranges: new Map() })
    } else {
      memory += bytes
      requireKit(memory <= 64 * MiB)
      const content = read(pack.fd, offset, bytes)
      requireKit(digest(content) === sha256)
      assets.set(name, { content })
    }
  }
  requireKit(at === pack.size)
  const config = JSON.parse(assets.get('host/config.json').content)
  requireKit(
    config.fileOnly === true &&
      !config.local &&
      !config.gateway &&
      !config.publicLayers &&
      !config.relay &&
      !config.examples,
  )
  for (const image of images) {
    const disk = config[image]
    const entry = assets.get('host' + disk.url)
    requireKit(entry.sha256 === disk.sha256 && entry.bytes === disk.bytes)
    let start = 0
    for (const [size, sha256] of disk.ranges) {
      requireKit(Number.isSafeInteger(size) && size > 0 && size <= 512 * 1024)
      const end = start + size - 1
      entry.ranges.set('bytes=' + start + '-' + end, {
        start,
        end,
        size,
        sha256,
      })
      start += size
    }
    requireKit(start === entry.bytes)
  }
  return { assets, headers, fd: pack.fd }
}

const types = {
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.html': 'text/html; charset=utf-8',
  '.wasm': 'application/wasm',
  '.erofs': 'application/octet-stream',
}
const display = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}[.]localhost$/
async function start({ assets, headers, fd }) {
  let origin, port, policy
  const server = createServer(
    { requestTimeout: 10000, headersTimeout: 5000, maxHeaderSize: 8192 },
    (req, res) => {
      const reject = (status) => res.writeHead(status).end()
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      try {
        const host = req.headers.host ?? ''
        const preview =
          host.endsWith(':' + port) &&
          display.test(host.slice(0, -String(port).length - 1))
        const path = req.url
        if (
          !policy ||
          req.headersDistinct.host?.length !== 1 ||
          (!preview && host !== '127.0.0.1:' + port)
        )
          return reject(403)
        if (!['GET', 'HEAD'].includes(req.method)) return reject(405)
        const h = req.headers
        // An application can set cookies on its own display. Static files
        // ignore them, so they cannot stop that display from loading again.
        if (
          (!preview && 'cookie' in h) ||
          'authorization' in h ||
          'proxy-authorization' in h ||
          'upgrade' in h ||
          'transfer-encoding' in h ||
          ('content-length' in h && h['content-length'] !== '0') ||
          ('origin' in h && h.origin !== 'http://' + host) ||
          (!preview &&
            'sec-fetch-site' in h &&
            !['none', 'same-origin'].includes(h['sec-fetch-site'])) ||
          ('service-worker' in h && (!preview || path !== '/potty-sw.js'))
        )
          return reject(403)
        const area = preview ? 'preview' : 'host'
        const name =
          area +
          (path === (preview ? '/__potty/' : '/') ? path + 'index.html' : path)
        const asset = assets.get(name)
        if (!asset) return reject(404)
        let content = asset.content
        if (asset.ranges) {
          const range = asset.ranges.get(h.range)
          if (!range) return reject(416)
          content = read(fd, asset.offset + range.start, range.size)
          if (digest(content) !== range.sha256) return reject(500)
          res.statusCode = 206
          res.setHeader(
            'Content-Range',
            'bytes ' + range.start + '-' + range.end + '/' + asset.bytes,
          )
          res.setHeader('Accept-Ranges', 'bytes')
        } else if ('range' in h) return reject(416)
        res.writeHead(res.statusCode, {
          ...policy[area],
          'Content-Type': types[extname(name)] ?? 'text/plain; charset=utf-8',
          'Content-Length': content.length,
        })
        res.end(req.method === 'HEAD' ? undefined : content)
      } catch {
        if (res.headersSent) res.destroy()
        else reject(500)
      }
    },
  )
  server.maxConnections = 32
  server.timeout = 15000
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  port = server.address().port
  origin = 'http://127.0.0.1:' + port
  const replace = (text) =>
    text
      .replaceAll('https://owner.invalid', origin)
      .replaceAll(
        'https://{slot}.preview.invalid',
        'http://{slot}.localhost:' + port,
      )
      .replaceAll('https://*.preview.invalid', 'http://*.localhost:' + port)
  for (const [name, asset] of assets)
    if (name === 'host/config.json' || name.startsWith('preview/'))
      asset.content = Buffer.from(replace(asset.content.toString('utf8')))
  policy = JSON.parse(replace(JSON.stringify(headers)))
  const stop = () => {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
    server.close(() => closeSync(fd))
    server.closeAllConnections()
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  console.log(
    'Open ' + origin + '/ and choose Open file. Press Ctrl+C to stop.',
  )
}

if (import.meta.main) {
  if (
    process.argv.length > 3 ||
    (process.argv[2] !== undefined && process.argv[2] !== '--verify')
  ) {
    console.error('Use node start.mjs [--verify]')
    process.exitCode = 1
  } else
    try {
      const kit = verify()
      if (process.argv[2] === '--verify') {
        closeSync(kit.fd)
        console.log('Verified offline review assets.')
      } else await start(kit)
    } catch {
      console.error('Cannot verify or open the offline review kit.')
      process.exitCode = 1
    }
}
