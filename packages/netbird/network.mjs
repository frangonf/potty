import { NetbirdError } from './errors.mjs'
import { addressKind, publicIP, publicName, validName } from './options.mjs'

/** @import { NetbirdClient, Socket } from './index.mjs' */
/** @import { EnrollmentConfig, Peer, PeerState } from './peer.ts' */

/** @type {(code: NetbirdError['code']) => never} */
const fail = (code) => {
  throw new NetbirdError(code)
}
/**
 * @param {Peer} peer
 * @param {EnrollmentConfig['exitNode']} [exitNode]
 * @param {NonNullable<EnrollmentConfig['privateDNS']>} [privateDNS]
 * @param {number[]} [listenPorts]
 * @returns {Omit<NetbirdClient, 'connect' | 'onStatus'>}
 */
export function bindPeer(peer, exitNode, privateDNS = [], listenPorts = []) {
  /** @typedef {{ accept(): Promise<Socket>, close(): Promise<void> }} Listener */
  /** @type {Map<number, Listener>} */
  const listeners = new Map()
  /**
   * @param {number} port
   * @returns {Promise<Listener>}
   */
  async function listen(port) {
    if (closed) fail('CLOSED')
    if (!listenPorts.includes(port)) fail('DENIED')
    if (listeners.has(port)) fail('BUSY')
    let waiting = false
    /** @type {Promise<void> | undefined} */
    let stopped
    /** @type {Listener} */
    const listener = {
      async accept() {
        if (stopped || closed) fail('CLOSED')
        if (waiting) fail('BUSY')
        capacity()
        pending++
        waiting = true
        try {
          const raw = await peer.accept(port)
          if (closed || stopped) {
            raw.close()
            fail('CLOSED')
          }
          const socket = wrapSocket(raw, () => sockets.delete(socket))
          sockets.add(socket)
          return socket
        } catch {
          fail(closed || stopped ? 'CLOSED' : 'IO')
        } finally {
          pending--
          waiting = false
        }
      },
      close() {
        return (stopped ??= peer
          .unlisten(port)
          .catch(() => {})
          .finally(() => listeners.delete(port)))
      },
    }
    listeners.set(port, listener)
    try {
      await peer.listen(port)
      if (closed) fail('CLOSED')
      return listener
    } catch {
      listeners.delete(port)
      return fail(closed ? 'CLOSED' : 'IO')
    }
  }
  /** @type {Set<Socket>} */
  const publicSockets = new Set()
  let switching = false,
    revision = 0
  // Undefined until a caller chooses. Null means the caller turned exits off.
  /** @type {string | null | undefined} */
  let choice
  /** @param {string | null} id */
  async function selectExit(id) {
    if (closed) fail('CLOSED')
    if (!exitNode || (id !== null && (typeof id !== 'string' || !id)))
      fail('DENIED')
    if (switching) fail('BUSY')
    switching = true
    revision++
    choice = null
    for (const socket of publicSockets) socket.close()
    try {
      await peer.selectExit(id ?? '')
      choice = id
    } catch {
      fail('NO_ROUTE')
    } finally {
      switching = false
    }
  }
  /** @type {Set<Socket>} */
  const sockets = new Set()
  /** @type {Promise<void> | undefined} */
  let closed
  let pending = 0
  /** @type {{ ip: string, result: 'waiting' | 'unanswered' | 'reply' | 'failed' } | null} */
  let lastPing = null
  function capacity() {
    if (closed) fail('CLOSED')
    if (sockets.size + pending >= 128) fail('BUSY')
  }
  /** @param {string} ip */
  function allows(ip) {
    return addressKind(ip) === 'private' || (!!exitNode && publicIP(ip))
  }
  /** @param {PeerState} state */
  function selected({ management, synced, exitIP, exitID }) {
    if (
      switching ||
      choice === null ||
      (choice !== undefined && exitID !== choice)
    )
      return null
    return management && synced && addressKind(exitIP) === 'private'
      ? (exitIP ?? null)
      : null
  }
  async function throughExit() {
    const version = revision
    const state = await peer.status('')
    if (version !== revision) fail('NO_ROUTE')
    if (closed) fail('CLOSED')
    if (!selected(state)) fail('NO_ROUTE')
    return state
  }
  /**
   * @param {string} name
   * @returns {Promise<string[]>}
   */
  async function lookup(name) {
    capacity()
    pending++
    try {
      name = name.toLowerCase().replace(/\.$/, '')
      const ip = await peer.lookup(name)
      if (closed) fail('CLOSED')
      if (addressKind(ip) === 'private') return [ip]
      if (ip || !validName(name)) fail('ENOTFOUND')
      const zone = privateDNS.find(
        ({ suffix }) => name === suffix || name.endsWith('.' + suffix),
      )
      if (zone) {
        const result = await peer.resolve(name, zone.dns)
        if (closed) fail('CLOSED')
        if (addressKind(result) !== 'private') fail('ENOTFOUND')
        return [result]
      }
      if (!exitNode) fail('ENOTFOUND')
      const version = revision
      const local = await throughExit()
      if (!publicName(name, local.name)) fail('ENOTFOUND')
      const result = await peer.resolve(name, exitNode.dns)
      if (closed) fail('CLOSED')
      if (version !== revision) fail('NO_ROUTE')
      if (!publicIP(result)) fail('ENOTFOUND')
      return [result]
    } catch (error) {
      if (
        error instanceof NetbirdError &&
        ['CLOSED', 'ENOTFOUND', 'NO_ROUTE'].includes(error.code)
      )
        throw error
      return fail('DNS_FAILED')
    } finally {
      pending--
    }
  }
  /**
   * @param {Parameters<NetbirdClient['dial']>[0]} options
   * @returns {Promise<Socket>}
   */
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
    /** @type {PromiseWithResolvers<never>} */
    const cancel = Promise.withResolvers()
    const abort = () => cancel.reject(new NetbirdError('CANCELLED'))
    signal?.addEventListener('abort', abort, { once: true })
    async function open() {
      if (!addressKind(host) && !/^\d[\d.]*$/.test(host))
        host = /** @type {string} */ ((await lookup(host))[0])
      if (!allows(host)) fail('DENIED')
      capacity()
      pending++
      try {
        const viaExit = publicIP(host)
        const version = revision
        if (viaExit) await throughExit()
        if (closed || signal?.aborted) fail('CANCELLED')
        const raw = await peer.dial(protocol + '4', host, port)
        if (closed || signal?.aborted || (viaExit && version !== revision)) {
          raw.close()
          fail('CANCELLED')
        }
        const socket = wrapSocket(raw, () => {
          sockets.delete(socket)
          publicSockets.delete(socket)
        })
        if (viaExit) publicSockets.add(socket)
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
      return fail('IO')
    } finally {
      signal?.removeEventListener('abort', abort)
    }
  }
  /** @returns {ReturnType<NetbirdClient['status']>} */
  async function status() {
    if (closed) fail('CLOSED')
    const ping = lastPing
    const state = await peer.status(ping?.ip || '')
    const active = selected(state)
    const exit = exitNode && {
      ip: active,
      dns: exitNode.dns,
      ...(state.exits && {
        available: state.exits,
        active: active ? state.exitID || null : null,
        choice,
      }),
    }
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
      ...(state.wasmBytes ? { wasmBytes: state.wasmBytes } : {}),
      ...(listenPorts.length ? { listening: [...listeners.keys()] } : {}),
      ...(state.subnets ? { subnets: state.subnets } : {}),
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
  /**
   * @param {string} ip
   * @param {number} [timeoutMs]
   */
  async function ping(ip, timeoutMs = 3000) {
    if (
      closed ||
      !allows(ip) ||
      pending + sockets.size >= 128 ||
      !Number.isFinite(timeoutMs) ||
      timeoutMs < 1
    )
      return false
    /** @type {NonNullable<typeof lastPing>} */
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
  /** @returns {Promise<void>} */
  function close() {
    if (!closed) {
      closed = Promise.resolve().then(() => peer.stop())
      for (const listener of listeners.values()) void listener.close()
      for (const socket of sockets) socket.close()
    }
    return closed
  }
  return { listen, dial, lookup, allows, status, ping, selectExit, close }
}

// Keep one pending read and one pending writer per socket. Callers apply
// backpressure by awaiting each operation.
/**
 * @param {Socket} raw
 * @param {() => void} release
 * @returns {Socket}
 */
function wrapSocket(raw, release) {
  let closed = false,
    reading = false,
    writing = false,
    ended = false
  /**
   * @template T
   * @param {() => Promise<T>} call
   * @returns {Promise<T>}
   */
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
