import type {
  NetBackend,
  NetConnection,
  NetConnectionEvents,
} from 'unkernel/web'
import type { Socket, NetbirdClient } from '@potty/netbird'

type DatagramConnect = NonNullable<NetBackend['udp']>

type NetDatagramEvents = Parameters<DatagramConnect>[1]

type NetDatagramSocket = ReturnType<DatagramConnect>

// Socket lifetime and backpressure shared by both guest overlays. The
// caller owns authorization, DNS, the peer and which transports it exposes.
export function socketFlows(
  name: string,
  allows: (host: string, port: number) => boolean,
  dial: NetbirdClient['dial'],
  limit: number,
): Required<Pick<NetBackend, 'connect' | 'udp' | 'close'>> {
  const active: Set<() => void> = new Set()
  let stopped = false

  /** Exactly one set of events is present. It selects the protocol. */

  function flow(
    { host, port }: { host: string; port: number },
    tcp: NetConnectionEvents | null,
    udp: NetDatagramEvents | null,
  ) {
    if (
      stopped ||
      !allows(host, port) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      active.size >= limit
    )
      throw Error(name + ' destination unavailable')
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
      // Keep abandoned dials counted until the dial deadline expires.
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
      finish(Error(name + ' connection failed'))
    }
    active.add(destroy)
    async function open() {
      const conn = await dial({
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

    close() {
      stopped = true
      for (const destroy of active) destroy()
    },
  }
}
