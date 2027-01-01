import { hash } from 'node:crypto'
import { request, type IncomingMessage, type Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { chunkSize, idle, socketRequest } from './connect-wire.ts'

// The only upgrade destination is the trusted CLI on IPv4 loopback. It
// terminates RFC 6455 before passing bounded application messages onward.
export function proxySocket(
  server: Server,
  origin: string,
  port: number,
  key: string,
  path: string,
) {
  const host = new URL(origin).host
  let active: (() => void) | undefined
  function upgrade(req: IncomingMessage, client: Duplex, head: Buffer) {
    const protocol = req.headers['sec-websocket-protocol']
    // Vite retains its own HMR upgrade. Reserve /api exclusively for the
    // approved path and reject subprotocols there, including Vite's own.
    if (
      (protocol === 'vite-hmr' || protocol === 'vite-ping') &&
      !/^\/api(?:[/?]|$)/.test(req.url ?? '')
    )
      return
    const nonce = socketRequest(req, host, origin, path)
    const bound = server.address()
    if (
      !nonce ||
      active ||
      head.length ||
      !bound ||
      typeof bound === 'string' ||
      bound.address !== '127.0.0.1' ||
      bound.address + ':' + bound.port !== host ||
      req.socket.remoteAddress !== '127.0.0.1'
    )
      return client.destroy()
    const upstream = request({
      host: '127.0.0.1',
      port,
      path,
      method: 'GET',
      agent: false,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        Origin: origin,
        'X-Potty-Key': key,
        'Sec-WebSocket-Key': nonce,
        'Sec-WebSocket-Version': '13',
      },
    })
    let helper: Duplex | undefined
    const timer = setTimeout(close, 18000)
    function close() {
      if (active !== close) return
      active = undefined
      clearTimeout(timer)
      upstream.destroy()
      helper?.destroy()
      client.destroy()
    }
    active = close
    client.on('error', close).once('close', close).once('end', close)
    client.once('data', close)
    client.resume()
    upstream.on('error', close).once('response', close)
    upstream.once('upgrade', (response, channel, data) => {
      if (active !== close) return channel.destroy()
      helper = channel
      channel.on('error', close).once('close', close).once('end', close)
      const accept = hash(
        'sha1',
        nonce + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11',
        'base64',
      )
      if (
        response.statusCode !== 101 ||
        response.headers['sec-websocket-accept'] !== accept ||
        response.headers.upgrade?.toLowerCase() !== 'websocket' ||
        response.headers['sec-websocket-protocol'] !== undefined ||
        response.headers['sec-websocket-extensions'] !== undefined ||
        data.length > chunkSize
      )
        return close()
      clearTimeout(timer)
      req.socket.setTimeout(idle, close)
      client.off('data', close)
      client.write(
        'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' +
          accept +
          '\r\n\r\n',
      )
      if (data.length) client.write(data)
      channel.pipe(client)
      client.pipe(channel)
    })
    upstream.end()
  }
  server.on('upgrade', upgrade)
  return () => {
    server.off('upgrade', upgrade)
    active?.()
  }
}
