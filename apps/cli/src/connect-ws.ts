// Native-only terminator for one authenticated, explicitly approved path.
// The portable CLI loads ws only when --ws-path was supplied.
import type { IncomingMessage, Server } from 'node:http'
import { createRequire } from 'node:module'
import type { Duplex } from 'node:stream'
import {
  chunkSize,
  idle,
  socketRequest,
} from '../../../packages/network/src/connect-wire.ts'

type Client = {
  on(event: 'message', cb: (bytes: Buffer, binary: boolean) => void): void
  on(event: 'error' | 'close', cb: () => void): void
  send(
    body: Buffer,
    options: { binary: boolean },
    callback: (error?: Error) => void,
  ): void
  pause(): void
  resume(): void
  terminate(): void
  close(code: number): void
}
type ServerType = {
  handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    ready: (client: Client) => void,
  ): void
  close(): void
}
const { WebSocketServer } = createRequire(import.meta.url)('ws') as {
  WebSocketServer: new (options: Record<string, number | boolean>) => ServerType
}

export function acceptSockets(
  server: Server,
  options: {
    origin: string
    host: string
    path: string
    authorized(req: IncomingMessage): boolean
    notify(event: object): void
    read(req: IncomingMessage, limit: number): Promise<Buffer>
  },
) {
  const sockets = new WebSocketServer({
    noServer: true,
    clientTracking: false,
    allowSynchronousEvents: false,
    maxPayload: chunkSize,
    maxBufferedChunks: 256,
    maxFragments: 256,
    maxPendingAutoPongs: 4,
    closeTimeout: 1000,
    perMessageDeflate: false,
  })
  let last = 0
  let active: ReturnType<typeof open> | undefined
  function open(id: number, req: IncomingMessage, raw: Duplex, head: Buffer) {
    let client: Client | undefined
    let ended = false,
      busy = false,
      awaiting = false
    const queue: { bytes: Buffer; binary: boolean }[] = []
    let queued = 0
    const fail = () => stop()
    function stop(clean = false) {
      if (ended) return
      ended = true
      active = undefined
      clearTimeout(timer)
      clearTimeout(ack)
      queue.length = 0
      if (clean && client) client.close(1000)
      else {
        client?.terminate()
        raw.destroy()
      }
      options.notify({ id, ws: 'stop' })
    }
    const timer = setTimeout(fail, 15000)
    let ack: ReturnType<typeof setTimeout> | undefined
    raw.on('error', fail).once('end', fail).once('close', fail)
    raw.once('data', fail)
    raw.resume()
    function pump() {
      if (ended || awaiting) return
      const next = queue.shift()
      if (!next) return client!.resume()
      awaiting = true
      client!.pause()
      queued -= next.bytes.length
      ack = setTimeout(fail, 15000)
      options.notify({
        id,
        ws: next.binary ? 'binary' : 'text',
        data: next.bytes.toString('base64'),
      })
    }
    function ready(peer: Client) {
      client = peer
      clearTimeout(timer)
      req.socket.setTimeout(idle, fail)
      peer.on('error', fail)
      peer.on('close', fail)
      peer.on('message', (bytes, binary) => {
        if (ended) return
        // pause() cannot prevent messages already parsed from one TCP read.
        if (
          queue.length >= 8 ||
          !Buffer.isBuffer(bytes) ||
          queued + bytes.length > chunkSize
        )
          return fail()
        queued += bytes.length
        queue.push({ bytes, binary })
        pump()
      })
    }
    async function receive(action: string, request: IncomingMessage) {
      if (busy) {
        fail()
        return 409
      }
      busy = true
      const deadline = setTimeout(fail, 15000)
      try {
        const payload = action === 'text' || action === 'binary'
        const body = await options.read(request, payload ? chunkSize : 0)
        if (ended) return 409
        if (action === 'ready' && !client) {
          raw.off('data', fail)
          sockets.handleUpgrade(req, raw, head, ready)
          if (!client) return 409
        } else if (action === 'error') fail()
        else if (!client) {
          fail()
          return 409
        } else if (action === 'end') stop(true)
        else if (action === 'ack' && awaiting) {
          clearTimeout(ack)
          awaiting = false
          pump()
        } else if (payload) {
          const peer = client
          await new Promise<void>((resolve, reject) =>
            peer.send(body, { binary: action === 'binary' }, (error) =>
              error ? reject(error) : resolve(),
            ),
          )
        } else {
          fail()
          return 409
        }
        return 204
      } catch {
        fail()
        return 400
      } finally {
        clearTimeout(deadline)
        busy = false
      }
    }
    return { stop, receive }
  }
  server.on('upgrade', (req, socket, head) => {
    if (
      active ||
      head.length ||
      !options.authorized(req) ||
      !socketRequest(req, options.host, options.origin, options.path)
    )
      return socket.destroy()
    active = open(++last, req, socket, head)
    options.notify({ id: last, ws: 'open' })
  })
  return {
    close() {
      active?.stop()
      sockets.close()
    },
    async receive(path: string, req: IncomingMessage) {
      const route =
        /^ws\/([1-9][0-9]*)\/(ready|ack|text|binary|end|error)$/.exec(path)
      if (!active || !route || Number(route[1]) !== last) return 409
      return active.receive(route[2]!, req)
    },
  }
}
