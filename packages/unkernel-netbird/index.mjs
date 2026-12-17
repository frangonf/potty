export { publishGuest } from './publish.mjs'
// A guest borrows a connected client by default. Share it only between
// mutually trusted guests. Unkernel calls close when its NetStack stops.
export function netbirdBackend(peer, { owned = false } = {}) {
  const active = new Set()
  let stopped = false,
    closing
  function flow({ host, port }, events, udp) {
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
    let socket,
      closed = false,
      paused = false,
      resumeRead,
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
    function finish(error) {
      if (closed) return
      destroy()
      events.onClose(error)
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
        return conn.close()
      }
      socket = conn
      if (!udp) events.onConnect()
    }
    const ready = open()
    async function read() {
      await ready
      while (!closed) {
        const data = await socket.read()
        if (paused && !closed)
          await new Promise((resolve) => {
            resumeRead = resolve
          })
        if (closed) return
        if (data === null) {
          if (udp) return finish(null)
          eof = true
          events.onEnd()
          if (ended) finish(null)
          return
        }
        if (udp) events.onMessage(data)
        else events.onData(data)
      }
    }
    read().catch(() => {
      active.delete(destroy)
      fail()
    })
    let writes = ready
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
          await socket.write(copy)
          pending--
          buffered -= copy.length
          if (!closed && !udp) events.onDrain()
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
            await socket.end()
            ended = true
            if (eof) finish(null)
          })
          .catch(fail)
      },
    }
  }
  return {
    connect: (addr, events) => flow(addr, events, false),
    udp: (addr, events) => flow(addr, events, true),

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
