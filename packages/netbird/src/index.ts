import { bindPeer } from './network.ts'
import { driver } from './driver.ts'
import { enrollmentOptions, allowedPorts } from './options.ts'
import { NetbirdError } from './errors.ts'
import { forgetIdentity as forget } from './identity.ts'
export const forgetIdentity: (options: {
  name: string
  managementURL?: string
}) => Promise<void> = forget
export { NetbirdError }
import type { Enrollment, NetbirdStatus, DeviceChallenge } from '../types.mjs'
export type { Enrollment, NetbirdStatus, DeviceChallenge } from '../types.mjs'
export interface NetbirdOptions extends Enrollment {
  assets: string
  listenPorts?: number[]
  signal?: AbortSignal
  onAuth?: (request: DeviceChallenge) => void
}
export interface Socket {
  read(): Promise<Uint8Array | null>
  write(bytes: Uint8Array): Promise<void>
  end(): Promise<void>
  close(): void
}
export interface NetbirdClient {
  connect(): Promise<void>
  listen(
    port: number,
  ): Promise<{ accept(): Promise<Socket>; close(): Promise<void> }>
  dial(options: {
    host: string
    port: number
    protocol?: 'tcp' | 'udp'
    signal?: AbortSignal
  }): Promise<Socket>
  allows(ip: string): boolean
  lookup(name: string): Promise<string[]>
  ping(ip: string, timeoutMs?: number): Promise<boolean>
  selectExit(id: string | null): Promise<void>
  status(): Promise<NetbirdStatus>
  onStatus(listener: (status: NetbirdStatus | null) => void): () => void
  close(): Promise<void>
}

import type { EnrollmentConfig } from './peer.ts'

export function createNetbird(options: NetbirdOptions): NetbirdClient {
  let assets: URL

  let config: EnrollmentConfig | undefined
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
    config = enrollmentOptions(options, location.origin) as EnrollmentConfig
    config.listenPorts = allowedPorts(options.listenPorts ?? [])
    if (config.deviceLogin && typeof options.onAuth !== 'function')
      throw Error()
  } catch {
    throw new NetbirdError('CONFIG')
  }
  const { signal, onAuth } = options

  let runtime: ReturnType<typeof driver> | undefined

  let network: ReturnType<typeof bindPeer> | undefined

  let boot: Promise<void> | undefined

  let closed: Promise<void> | undefined

  let timer: ReturnType<typeof setTimeout> | undefined

  let tick: ReturnType<typeof setTimeout> | undefined

  const subscribers: Set<Parameters<NetbirdClient['onStatus']>[0]> = new Set()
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
    const enrollment = config as EnrollmentConfig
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

  function close(): Promise<void> {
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
