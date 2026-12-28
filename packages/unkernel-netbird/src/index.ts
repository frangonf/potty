/// <reference lib="esnext.disposable" preserve="true" />
export { publishGuest } from './publish.ts'
import type { NetBackend } from 'unkernel/web'
import { socketFlows } from './flows.ts'
import type { NetbirdClient, NetbirdStatus } from '@potty/netbird'
export interface NetbirdBackend extends NetBackend {
  status(): Promise<NetbirdStatus>
  close(): Promise<void>
}

// A guest borrows a connected client by default. Share it only between
// mutually trusted guests. Unkernel calls close when its NetStack stops.

export function netbirdBackend(
  peer: NetbirdClient,
  { owned = false }: { owned?: boolean } = {},
): NetbirdBackend {
  const flows = socketFlows(
    'NetBird',
    (host) => peer.allows(host),
    (opts) => peer.dial(opts),
    128,
  )
  let stopped = false
  let closing: Promise<void> = Promise.resolve()
  return {
    connect: flows.connect,
    udp: flows.udp,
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
        flows.close()
        closing = owned ? peer.close() : Promise.resolve()
      }
      return closing
    },
  }
}
