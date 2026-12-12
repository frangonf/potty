// NetBird owns every socket. The Unkernel gateway owns 10.0.2.0/24.
function addressKind(ip) {
  if (typeof ip !== 'string') return false
  const parts = ip.split('.').map(Number)
  if (
    parts.length !== 4 ||
    parts.join('.') !== ip ||
    !parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
  )
    return false
  const [a, b, c] = parts
  if (
    a === 0 ||
    a === 127 ||
    a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 10 && b === 0 && c === 2)
  )
    return false
  if (
    (a === 100 && b >= 64 && b <= 127) ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  )
    return 'private'
  return 'public'
}

export function publicIP(ip) {
  return addressKind(ip) === 'public'
}

function publicName(name, local) {
  const suffix = local
    ?.toLowerCase()
    .replace(/\.$/, '')
    .split('.')
    .slice(1)
    .join('.')
  return (
    suffix &&
    name.length <= 253 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(name) &&
    ![
      suffix,
      'netbird.cloud',
      'local',
      'localhost',
      'internal',
      'home.arpa',
      'test',
      'invalid',
      'onion',
    ].some((zone) => name === zone || name.endsWith('.' + zone))
  )
}

export async function joinNetbird(
  assets,
  { managementURL, setupKey, exitNode },
) {
  if (!globalThis.isSecureContext)
    throw Error('NetBird requires a secure context')
  try {
    const { join } = await import(new URL('netbird.mjs', assets).href)
    return netbirdBackend(await join(managementURL, setupKey), exitNode)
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

export function netbirdBackend(peer, exitNode) {
  const active = new Set()
  let lastPing = null
  let stopped = false,
    inFlight = 0
  function allowed(ip) {
    const kind = addressKind(ip)
    return kind === 'private' || (exitNode && kind === 'public')
  }

  // Status runs a management health probe. Share it across concurrent dials
  // and briefly reuse the result. WireGuard enforces its live route table.
  let snapshot, pendingStatus
  async function readStatus(refresh = false) {
    const target = lastPing?.ip || ''
    if (!refresh && snapshot && performance.now() < snapshot.until)
      return snapshot.value
    if (pendingStatus?.target === target) return pendingStatus.promise
    const request = { target, promise: peer.status(target) }
    pendingStatus = request
    snapshot = undefined
    try {
      const value = await request.promise
      if (pendingStatus === request)
        snapshot = { value, until: performance.now() + 2000 }
      return value
    } finally {
      if (pendingStatus === request) pendingStatus = undefined
    }
  }
  function selected({ management, synced, exitIP }) {
    return management && synced && addressKind(exitIP) === 'private'
      ? exitIP
      : null
  }
  async function throughExit() {
    const status = await readStatus()
    if (stopped || !selected(status))
      throw Error('No active NetBird exit route')
    return status
  }
  function flow({ host, port }, events, udp) {
    if (
      stopped ||
      !allowed(host) ||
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
    async function open() {
      if (publicIP(host)) await throughExit()
      if (closed) {
        active.delete(destroy)
        return
      }
      const conn = await peer.dial(udp ? 'udp4' : 'tcp4', host, port)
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
      const missing = Object.assign(Error('Unknown NetBird destination'), {
        code: 'ENOTFOUND',
      })
      if (stopped || active.size + inFlight >= 128) throw missing
      inFlight++
      try {
        name = name.toLowerCase().replace(/\.$/, '')
        const peerIP = await peer.lookup(name)
        if (!stopped && addressKind(peerIP) === 'private') return [peerIP]
        if (stopped || peerIP || !exitNode) throw missing
        const local = await throughExit()
        if (!publicName(name, local.name)) throw missing
        const ip = await peer.resolve(name, exitNode.dns)
        if (!stopped && publicIP(ip)) return [ip]
      } catch {
        // Hide transport errors and resolver details from the guest.
      } finally {
        inFlight--
      }
      throw missing
    },
    async status() {
      if (stopped) throw Error('NetBird closed')
      const ping = lastPing
      const status = await readStatus(true)
      const exit = exitNode && { ip: selected(status), dns: exitNode.dns }
      const {
        ip,
        name,
        management,
        signal,
        synced,
        peers,
        connected,
        targetState,
      } = status
      return {
        ip,
        name,
        management,
        signal,
        synced,
        peers,
        connected,
        ...(exit ? { exitNode: exit } : {}),
        ping: ping
          ? {
              ip: ping.ip,
              result: ping.result,
              state: publicIP(ping.ip)
                ? exit?.ip
                  ? 'Routed'
                  : 'No route'
                : targetState,
            }
          : null,
      }
    },
    async ping(ip, timeoutMs) {
      if (stopped || !allowed(ip) || active.size + inFlight >= 128) return false
      // Keep the most recent outcome visible during continuous ping.
      if (lastPing?.ip !== ip) lastPing = { ip, result: 'waiting' }
      const attempt = lastPing
      inFlight++
      try {
        if (publicIP(ip)) await throughExit()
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
