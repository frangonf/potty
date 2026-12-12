// NetBird owns the overlay and its ACLs. Never fall back to the host, Wisp,
// fetch, or public DNS. The Unkernel gateway owns 10.0.2.0/24.
function privateIP(ip) {
  if (typeof ip !== 'string') return false
  const parts = ip.split('.').map(Number)
  if (
    parts.length !== 4 ||
    parts.join('.') !== ip ||
    !parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
  )
    return false
  const [a, b, c] = parts
  return (
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 10 && (b !== 0 || c !== 2)) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  )
}

export async function joinNetbird(assets, { managementURL, setupKey }) {
  if (!globalThis.isSecureContext)
    throw Error('NetBird requires a secure context')
  try {
    const { join } = await import(new URL('netbird.mjs', assets).href)
    return netbirdBackend(await join(managementURL, setupKey))
  } catch (error) {
    // Do not surface Go logs, enrollment responses or the credential.
    if (error === 'NB_REJECTED')
      throw Error(
        'Management rejected the NetBird login. Verify the management URL, key usage and expiry in the same account.',
      )
    throw Error(
      'NetBird could not start. Check the browser assets, management URL and setup key.',
    )
  }
}

export function netbirdBackend(peer) {
  const active = new Set()
  let lastPing = null
  let stopped = false,
    inFlight = 0
  function flow({ host, port }, events, udp) {
    if (
      stopped ||
      !privateIP(host) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      active.size + inFlight >= 128
    )
      throw Error('NetBird destination unavailable')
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
    const ready = peer.dial(udp ? 'udp4' : 'tcp4', host, port).then((conn) => {
      if (closed) {
        active.delete(destroy)
        return conn.close()
      }
      socket = conn
      if (!udp) events.onConnect()
    })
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
      const ip =
        !stopped && (await peer.lookup(name.toLowerCase().replace(/\.$/, '')))
      if (!privateIP(ip))
        throw Object.assign(Error('Unknown NetBird peer'), {
          code: 'ENOTFOUND',
        })
      return [ip]
    },
    async status() {
      if (stopped) throw Error('NetBird closed')
      const ping = lastPing
      const {
        ip,
        name,
        management,
        signal,
        synced,
        peers,
        connected,
        targetState,
      } = await peer.status(ping?.ip || '')
      return {
        ip,
        name,
        management,
        signal,
        synced,
        peers,
        connected,
        ping: ping
          ? { ip: ping.ip, result: ping.result, state: targetState }
          : null,
      }
    },
    async ping(ip, timeoutMs) {
      if (stopped || !privateIP(ip) || active.size + inFlight >= 128)
        return false
      // Keep the most recent outcome visible during continuous ping.
      if (lastPing?.ip !== ip) lastPing = { ip, result: 'waiting' }
      const attempt = lastPing
      inFlight++
      try {
        const answered = await peer.ping(ip, Math.min(10000, timeoutMs))
        attempt.result = answered ? 'reply' : 'unanswered'
        return answered && !stopped
      } catch {
        attempt.result = 'failed'
        return false
      } finally {
        inFlight--
      }
    },
    close() {
      if (stopped) return
      stopped = true
      for (const destroy of active) destroy()
      void peer.stop()
    },
  }
}
