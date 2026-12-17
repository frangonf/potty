import { bindPeer } from './network.mjs'
import { driver } from './driver.mjs'
import { enrollmentOptions, allowedPorts } from './options.mjs'
import { NetbirdError } from './errors.mjs'
export { forgetIdentity } from './identity.mjs'
export { NetbirdError }
/** @import { NetbirdClient, NetbirdOptions } from './index.mjs' */
/** @import { EnrollmentConfig } from './peer.ts' */

/**
 * @param {NetbirdOptions} options
 * @returns {NetbirdClient}
 */
export function createNetbird(options) {
  /** @type {URL} */
  let assets
  /** @type {EnrollmentConfig | undefined} */
  let config
  try {
    if (!globalThis.isSecureContext) throw Error()
    assets = new URL(options.assets, location.origin)
    if (
      assets.origin !== location.origin ||
      !assets.pathname.endsWith('/') ||
      assets.search ||
      assets.hash ||
      assets.username ||
      assets.password
    )
      throw Error()
    config = /** @type {EnrollmentConfig} */ (
      enrollmentOptions(options, location.origin)
    )
    config.listenPorts = allowedPorts(options.listenPorts ?? [])
    if (config.deviceLogin && typeof options.onAuth !== 'function')
      throw Error()
  } catch {
    throw new NetbirdError('CONFIG')
  }
  const { signal, onAuth } = options
  /** @type {ReturnType<typeof driver> | undefined} */
  let runtime
  /** @type {ReturnType<typeof bindPeer> | undefined} */
  let network
  /** @type {Promise<void> | undefined} */
  let boot
  /** @type {Promise<void> | undefined} */
  let closed
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let tick
  /** @type {Set<Parameters<NetbirdClient['onStatus']>[0]>} */
  const subscribers = new Set()
  function clear() {
    signal?.removeEventListener('abort', cancel)
    clearTimeout(timer)
    clearTimeout(tick)
    subscribers.clear()
    config = undefined
  }
  function cancel() {
    runtime?.terminate(new NetbirdError('CANCELLED'))
    void close()
  }
  let sample = 0
  async function refresh() {
    clearTimeout(tick)
    const run = ++sample
    if (!network || closed || !subscribers.size) return
    try {
      const value = await network.status().catch(() => null)
      if (run !== sample) return
      for (const listener of subscribers) {
        try {
          listener(value)
        } catch {}
      }
    } catch {}
    if (!closed && subscribers.size) tick = setTimeout(refresh, 5000)
  }
  async function start() {
    if (signal?.aborted) throw new NetbirdError('CANCELLED')
    signal?.addEventListener('abort', cancel, { once: true })
    const enrollment = /** @type {EnrollmentConfig} */ (config)
    const { exitNode, privateDNS, listenPorts } = enrollment
    try {
      const peer = (runtime = driver(
        new URL('netbird-worker.mjs', assets),
        () => {
          clear()
          closed ??= Promise.resolve()
        },
        onAuth,
      ))
      timer = setTimeout(
        () => peer.terminate(new NetbirdError('TIMEOUT')),
        enrollment.deviceLogin ? 610000 : 60000,
      )
      const pending = peer.start(enrollment)
      config = undefined
      await pending
      if (closed) throw new NetbirdError('CLOSED')
      network = bindPeer(peer, exitNode, privateDNS, listenPorts)
      void refresh()
    } catch (e) {
      runtime?.terminate()
      clear()
      throw e instanceof NetbirdError ? e : new NetbirdError('START')
    } finally {
      clearTimeout(timer)
    }
  }
  /** @returns {Promise<void>} */
  function close() {
    if (!closed) {
      clear()
      if (network) closed = network.close()
      else {
        runtime?.terminate()
        closed = Promise.resolve()
      }
    }
    return closed
  }
  function current() {
    if (closed || !network) throw new NetbirdError('CLOSED')
    return network
  }
  return {
    connect: () =>
      closed ? Promise.reject(new NetbirdError('CLOSED')) : (boot ??= start()),
    async dial(addr) {
      return current().dial(addr)
    },
    allows: (ip) => !!network && !closed && network.allows(ip),
    async lookup(name) {
      return current().lookup(name)
    },
    async ping(ip, timeout) {
      return current().ping(ip, timeout)
    },
    async listen(port) {
      return current().listen(port)
    },
    async selectExit(id) {
      try {
        await current().selectExit(id)
      } finally {
        void refresh()
      }
    },
    async status() {
      return current().status()
    },
    onStatus(listener) {
      if (closed) throw new NetbirdError('CLOSED')
      subscribers.add(listener)
      if (subscribers.size === 1) {
        clearTimeout(tick)
        void refresh()
      }
      return () => {
        subscribers.delete(listener)
        if (!subscribers.size) clearTimeout(tick)
      }
    },
    close,
  }
}
