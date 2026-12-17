export { publishGuest } from './publish.mjs'
/** @import { NetBackend, NetConnection, NetConnectionEvents } from 'unkernel/web' */
/** @import { Socket } from '@potty/netbird' */
/** @typedef {NonNullable<NetBackend['udp']>} DatagramConnect */
/** @typedef {Parameters<DatagramConnect>[1]} NetDatagramEvents */
/** @typedef {ReturnType<DatagramConnect>} NetDatagramSocket */

// A guest borrows a connected client by default. Share it only between
// mutually trusted guests. Unkernel calls close when its NetStack stops.
/** @type {typeof import('./index.mjs').netbirdBackend} */
export function netbirdBackend(peer, { owned = false } = {}) {
  /** @type {Set<() => void>} */
  const active = new Set()
  let stopped = false
  /** @type {Promise<void>} */
  let closing = Promise.resolve()
  /**
   * Exactly one set of events is present. It selects the protocol.
   * @param {{ host: string, port: number }} address
   * @param {NetConnectionEvents | null} tcp
   * @param {NetDatagramEvents | null} udp
   */
  function flow({ host, port }, tcp, udp) {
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
    /** @type {Socket | undefined} */
    let socket
    /** @type {((value?: undefined) => void) | undefined} */
    let resumeRead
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
    /** @param {Error | null} error */
    function finish(error) {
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
    /** @type {Promise<unknown>} */
    let writes = ready
    /** @param {Uint8Array} bytes */
    function write(bytes) {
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
    connect: (addr, events) =>
      /** @type {NetConnection} */ (flow(addr, events, null)),
    udp: (addr, events) =>
      /** @type {NetDatagramSocket} */ (flow(addr, null, events)),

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
