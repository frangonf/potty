import { NetbirdError } from './errors.mjs'
import { addressKind, publicIP, publicName } from './options.mjs'

const fail = (code) => {
  throw new NetbirdError(code)
}
export function bindPeer(peer, exitNode) {
  const sockets = new Set()
  let closed,
    pending = 0,
    lastPing = null
  function capacity() {
    if (closed) fail('CLOSED')
    if (sockets.size + pending >= 128) fail('BUSY')
  }
  function allows(ip) {
    return addressKind(ip) === 'private' || (!!exitNode && publicIP(ip))
  }
  function selected({ management, synced, exitIP }) {
    return management && synced && addressKind(exitIP) === 'private'
      ? exitIP
      : null
  }
  async function throughExit() {
    const state = await peer.status('')
    if (closed) fail('CLOSED')
    if (!selected(state)) fail('NO_ROUTE')
    return state
  }
  async function lookup(name) {
    capacity()
    pending++
    try {
      name = name.toLowerCase().replace(/\.$/, '')
      const ip = await peer.lookup(name)
      if (closed) fail('CLOSED')
      if (addressKind(ip) === 'private') return [ip]
      if (ip || !exitNode) fail('ENOTFOUND')
      const local = await throughExit()
      if (!publicName(name, local.name)) fail('ENOTFOUND')
      const result = await peer.resolve(name, exitNode.dns)
      if (closed) fail('CLOSED')
      if (!publicIP(result)) fail('ENOTFOUND')
      return [result]
    } catch (error) {
      if (
        error instanceof NetbirdError &&
        ['CLOSED', 'ENOTFOUND', 'NO_ROUTE'].includes(error.code)
      )
        throw error
      fail('DNS_FAILED')
    } finally {
      pending--
    }
  }
  async function dial({ host, port, protocol = 'tcp', signal }) {
    capacity()
    if (signal?.aborted) fail('CANCELLED')
    if (
      !['tcp', 'udp'].includes(protocol) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      typeof host !== 'string'
    )
      fail('DENIED')
    const cancel = Promise.withResolvers()
    const abort = () => cancel.reject(new NetbirdError('CANCELLED'))
    signal?.addEventListener('abort', abort, { once: true })
    async function open() {
      if (!addressKind(host) && !/^\d[\d.]*$/.test(host))
        [host] = await lookup(host)
      if (!allows(host)) fail('DENIED')
      capacity()
      pending++
      try {
        if (publicIP(host)) await throughExit()
        if (closed || signal?.aborted) fail('CANCELLED')
        const raw = await peer.dial(protocol + '4', host, port)
        if (closed || signal?.aborted) {
          raw.close()
          fail('CANCELLED')
        }
        const socket = wrapSocket(raw, () => sockets.delete(socket))
        sockets.add(socket)
        return socket
      } finally {
        pending--
      }
    }
    try {
      return await Promise.race([open(), cancel.promise])
    } catch (error) {
      if (error instanceof NetbirdError) throw error
      fail('IO')
    } finally {
      signal?.removeEventListener('abort', abort)
    }
  }
  async function status() {
    if (closed) fail('CLOSED')
    const ping = lastPing
    const state = await peer.status(ping?.ip || '')
    const exit = exitNode && { ip: selected(state), dns: exitNode.dns }
    const {
      ip,
      name,
      management,
      signal,
      synced,
      peers,
      connected,
      targetState,
    } = state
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
  }
  async function ping(ip, timeoutMs = 3000) {
    if (
      closed ||
      !allows(ip) ||
      pending + sockets.size >= 128 ||
      !Number.isFinite(timeoutMs) ||
      timeoutMs < 1
    )
      return false
    const attempt = {
      ip,
      result: lastPing?.ip === ip ? lastPing.result : 'waiting',
    }
    lastPing = attempt
    pending++
    try {
      if (publicIP(ip)) await throughExit()
      const answered = await peer.ping(ip, Math.min(10000, timeoutMs))
      attempt.result = answered ? 'reply' : 'unanswered'
      return answered && !closed
    } catch {
      attempt.result = 'failed'
      return false
    } finally {
      pending--
    }
  }
  function close() {
    if (!closed) {
      closed = Promise.resolve().then(() => peer.stop())
      for (const socket of sockets) socket.close()
    }
    return closed
  }
  return { dial, lookup, allows, status, ping, close }
}

// Keep one pending read and one pending writer per socket. Callers apply
// backpressure by awaiting each operation.
function wrapSocket(raw, release) {
  let closed = false,
    reading = false,
    writing = false,
    ended = false
  async function io(call) {
    if (closed) fail('CLOSED')
    try {
      return await call()
    } catch {
      fail(closed ? 'CLOSED' : 'IO')
    }
  }
  return {
    async read() {
      if (reading) fail('BUSY')
      reading = true
      try {
        return await io(() => raw.read())
      } finally {
        reading = false
      }
    },
    async write(bytes) {
      if (writing) fail('BUSY')
      if (ended) fail('CLOSED')
      if (!(bytes instanceof Uint8Array) || bytes.length > 2 * 1024 * 1024)
        fail('DENIED')
      writing = true
      try {
        await io(() => raw.write(bytes))
      } finally {
        writing = false
      }
    },
    async end() {
      if (writing) fail('BUSY')
      if (ended) return
      ended = true
      await io(() => raw.end())
    },
    close() {
      if (!closed) {
        closed = true
        release()
        raw.close()
      }
    },
  }
}
