export { publishGuest } from './publish.ts'
import type {
  NetBackend,
  NetConnection,
  NetConnectionEvents,
} from 'unkernel/web'

import type { Socket } from '@potty/netbird'

type DatagramConnect = NonNullable<NetBackend['udp']>

type NetDatagramEvents = Parameters<DatagramConnect>[1]

type NetDatagramSocket = ReturnType<DatagramConnect>

// A guest borrows a connected client by default. Share it only between
// mutually trusted guests. Unkernel calls close when its NetStack stops.

export const netbirdBackend: typeof import('../index.mjs').netbirdBackend =
  function (peer, { owned = false } = {}) {
    const active: Set<() => void> = new Set()
    let stopped = false

    let closing: Promise<void> = Promise.resolve()
    /** Exactly one set of events is present. It selects the protocol. */

    function flow(
      { host, port }: { host: string; port: number },
      tcp: NetConnectionEvents | null,
      udp: NetDatagramEvents | null,
    ) {
      if (
        stopped ||
        !peer.allows(host) ||
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535 ||
        active.size >= 128
      )
        throw Error('NetBird destination unavailable')
      const controller = new AbortController()

      let socket: Socket | undefined

      let resumeRead: ((value?: undefined) => void) | undefined
      let closed = false,
        paused = false,
        buffered = 0,
        pending = 0,
        fin = false,
        eof = false,
        ended = false
      function destroy() {
        if (closed) return
        closed = true
        controller.abort()
        // Keep abandoned dials counted until the Go deadline expires.
        if (socket) active.delete(destroy)
        resumeRead?.()
        socket?.close()
      }

      function finish(error: Error | null) {
        if (closed) return
        destroy()
        tcp?.onClose(error)
        udp?.onClose(error)
      }
      function fail() {
        finish(Error('NetBird connection failed'))
      }
      active.add(destroy)
      async function open() {
        const conn = await peer.dial({
          host,
          port,
          protocol: udp ? 'udp' : 'tcp',
          signal: controller.signal,
        })
        if (closed) {
          active.delete(destroy)
          conn.close()
          return conn
        }
        socket = conn
        tcp?.onConnect()
        return conn
      }
      const ready = open()
      async function read() {
        const conn = await ready
        while (!closed) {
          const data = await conn.read()
          if (paused && !closed)
            await new Promise((resolve) => {
              resumeRead = resolve
            })
          if (closed) return
          if (data === null) {
            if (udp) return finish(null)
            eof = true
            tcp?.onEnd()
            if (ended) finish(null)
            return
          }
          udp?.onMessage(data)
          tcp?.onData(data)
        }
      }
      read().catch(() => {
        active.delete(destroy)
        fail()
      })

      let writes: Promise<unknown> = ready

      function write(bytes: Uint8Array) {
        if (closed || fin) return
        if (buffered + bytes.length > 2 * 1024 * 1024 || pending >= 2048)
          return fail()
        const copy = bytes.slice()
        buffered += copy.length
        pending++
        writes = writes
          .then(async () => {
            if (closed) return
            await (await ready).write(copy)
            pending--
            buffered -= copy.length
            if (!closed) tcp?.onDrain()
          })
          .catch(fail)
      }
      if (udp) return { send: write, close: destroy }
      return {
        write,
        destroy,
        get buffered() {
          return buffered
        },
        pause() {
          paused = true
        },
        resume() {
          paused = false
          resumeRead?.()
          resumeRead = undefined
        },
        end() {
          if (closed || fin) return
          fin = true
          writes
            .then(async () => {
              if (closed) return
              await (await ready).end()
              ended = true
              if (eof) finish(null)
            })
            .catch(fail)
        },
      }
    }
    return {
      connect: (addr, events) => flow(addr, events, null) as NetConnection,
      udp: (addr, events) => flow(addr, null, events) as NetDatagramSocket,

      async lookup(name) {
        if (stopped) throw Error('NetBird closed')
        const result = await peer.lookup(name)
        if (stopped) throw Error('NetBird closed')
        return result
      },
      async status() {
        if (stopped) throw Error('NetBird closed')
        return peer.status()
      },
      async ping(ip, timeoutMs) {
        return !stopped && (await peer.ping(ip, timeoutMs)) && !stopped
      },
      close() {
        if (!stopped) {
          stopped = true
          for (const destroy of active) destroy()
          closing = owned ? peer.close() : Promise.resolve()
        }
        return closing
      },
    }
  }
