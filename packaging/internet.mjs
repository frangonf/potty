// Private demonstration. The server independently checks SNI before dialing
// a public IPv4 address. It never accepts a client-supplied IP or port.
import { BlockList, isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { lookup } from 'node:dns/promises'
import { directBackend, policyBackend } from 'unkernel'
import { WebSocketServer } from 'ws'
import { networkPolicy } from '../dist/runtime/packages/session/options.mjs'
import { serveDemo } from './demo.mjs'

export const hosts = [
  'dl-cdn.alpinelinux.org',
  'alpinelinux.org',
  'www.alpinelinux.org',
  'github.com',
  'api.github.com',
  'raw.githubusercontent.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'registry.npmjs.org',
  'nodejs.org',
  'pypi.org',
  'files.pythonhosted.org',
  'index.crates.io',
  'static.crates.io',
  'crates.io',
  'example.com',
  'www.example.com',
  'www.google.com',
  'www.cloudflare.com',
  'www.wikipedia.org',
  'www.kernel.org',
  'httpbin.org',
]
const allowed = networkPolicy({ hosts })
const vpn = new BlockList()
vpn.addSubnet('100.64.0.0', 10)
const reserved = new BlockList()
for (const range of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
]) {
  const [ip, prefix] = range.split('/')
  reserved.addSubnet(ip, Number(prefix))
}

async function publicAddress(name, resolve) {
  const entries = await resolve(name, { all: true, family: 4 })
  const entry = entries.find(
    ({ address }) => isIPv4(address) && !reserved.check(address),
  )
  return entry?.address
}
export async function destination(info, resolve = lookup) {
  if (!allowed(info)) return false
  const host = await publicAddress(info.name, resolve)
  return host ? { host, port: 443 } : false
}

const run = promisify(execFile)
async function echoOnce(address, signal) {
  if (process.platform !== 'linux') return false
  await run('/usr/bin/ping', ['-4', '-n', '-c', '1', '-W', '2', address], {
    signal,
    timeout: 2300,
    maxBuffer: 8192,
    env: { LANG: 'C' },
  })
  return true
}

export function createPing({ resolve = lookup, echo = echoOnce } = {}) {
  let starts = [],
    pending = 0
  return async (name, disconnect) => {
    if (!hosts.includes(name)) return false
    const now = performance.now()
    starts = starts.filter((t) => now - t < 1000)
    if (starts.length >= 4 || pending >= 4) return false
    starts.push(now)
    pending++
    try {
      const timeout = AbortSignal.timeout(2600)
      const signal = disconnect
        ? AbortSignal.any([disconnect, timeout])
        : timeout
      const address = await publicAddress(name, resolve)
      if (!address || signal.aborted) return false
      return (await echo(address, signal)) === true && !signal.aborted
    } catch {
      return false
    } finally {
      pending--
    }
  }
}
export function allowUpgrade(req, origin) {
  return (
    req.url === '/internet' &&
    req.headers.origin === origin &&
    req.headers.host === new URL(origin).host
  )
}
function relay(ws) {
  const backend = policyBackend(directBackend(), (info) => destination(info))
  let sent = 0,
    ended = false
  const close = () => ws.terminate()
  const timer = setTimeout(close, 180000)
  const conn = backend.connect(
    { host: '198.18.0.1', port: 443 },
    {
      onConnect() {},
      onDrain() {},
      onData(data) {
        if (ws.readyState !== ws.OPEN) return
        sent += data.length
        if (sent > 64 * 1024 * 1024) return close()
        if (ws.bufferedAmount > 256 * 1024) conn.pause()
        ws.send(data, (err) => {
          if (err) close()
          else if (ws.bufferedAmount < 65536) conn.resume()
        })
      },
      onEnd() {
        ws.close(1000)
      },
      onClose(err) {
        ws.close(err ? 1008 : 1000)
      },
    },
  )
  ws.on('error', close)
  ws.on('close', () => {
    clearTimeout(timer)
    conn.destroy()
    backend.close()
  })
  ws.on('message', (bytes, binary) => {
    if (ended) return close()
    if (!binary) {
      if (bytes.toString() !== 'fin') return close()
      ended = true
      return conn.end()
    }
    sent += bytes.length
    if (
      sent > 64 * 1024 * 1024 ||
      conn.buffered + bytes.length > 2 * 1024 * 1024
    )
      return close()
    conn.write(bytes)
  })
}

export function lanPeers(bind, interfaces = networkInterfaces()) {
  const privateIPs = new BlockList()
  privateIPs.addSubnet('10.0.0.0', 8)
  privateIPs.addSubnet('172.16.0.0', 12)
  privateIPs.addSubnet('192.168.0.0', 16)
  if (!isIPv4(bind) || !privateIPs.check(bind))
    throw Error('Use an assigned private LAN IPv4 address')
  const nic = Object.values(interfaces)
    .flat()
    .find(
      (item) =>
        item.family === 'IPv4' && !item.internal && item.address === bind,
    )
  const prefix = Number(nic?.cidr?.split('/')[1])
  if (!Number.isInteger(prefix) || prefix < 1 || prefix > 32)
    throw Error('Missing local LAN interface or subnet')
  const subnet = new BlockList()
  subnet.addSubnet(bind, prefix)
  return (address) =>
    isIPv4(address) && privateIPs.check(address) && subnet.check(address)
}

export async function internetDemo(image, bind = '127.0.0.1', port = 5180) {
  const allowPeer =
    bind === '127.0.0.1'
      ? (ip) => ip === '127.0.0.1'
      : isIPv4(bind) && vpn.check(bind)
        ? (ip) => isIPv4(ip) && vpn.check(ip)
        : lanPeers(bind)
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 256 * 1024,
    perMessageDeflate: false,
  })
  let starts = []
  const demo = await serveDemo({
    image,
    bind,
    port,
    internet: { hosts },
    allowPeer,
    ping: createPing(),
    onUpgrade(req, socket, head, origin) {
      socket.on('error', () => socket.destroy())
      starts = starts.filter((t) => Date.now() - t < 60000)
      if (
        !allowUpgrade(req, origin) ||
        wss.clients.size >= 16 ||
        starts.length >= 180
      )
        return socket.destroy()
      starts.push(Date.now())
      wss.handleUpgrade(req, socket, head, relay)
    },
  })
  return {
    origin: demo.origin,
    close() {
      for (const ws of wss.clients) ws.terminate()
      wss.close()
      demo.close()
    },
  }
}

if (import.meta.main) {
  const [image, option, addressArg] = process.argv.slice(2)
  const lan = option === '--lan'
  if (
    !image ||
    (lan && !addressArg) ||
    (!lan && addressArg) ||
    process.argv.length > 5
  )
    throw Error('Supply ALPINE_EROFS [VPN_IP | --lan LAN_IP]')
  if (lan) lanPeers(addressArg)
  else if (option && (!isIPv4(option) || !vpn.check(option)))
    throw Error('Use --lan for a private LAN address')
  const demos = []
  const addresses = lan ? [addressArg] : ['127.0.0.1', option].filter(Boolean)
  for (const address of addresses) {
    const demo = await internetDemo(image, address)
    demos.push(demo)
    console.log('Potty HTTPS preview', demo.origin)
  }
  const stop = () => demos.forEach((d) => d.close())
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
}
