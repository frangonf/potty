import type { Enrollment, NetbirdStatus, DeviceChallenge } from './types.mjs'
export type { Enrollment, NetbirdStatus, DeviceChallenge } from './types.mjs'
export function forgetIdentity(options: {
  name: string
  managementURL?: string
}): Promise<void>
export interface NetbirdOptions extends Enrollment {
  assets: string
  listenPorts?: number[]
  signal?: AbortSignal
  onAuth?: (request: DeviceChallenge) => void
}
export class NetbirdError extends Error {
  readonly code:
    | 'IDENTITY'
    | 'DEVICE'
    | 'CONFIG'
    | 'START'
    | 'REJECTED'
    | 'CANCELLED'
    | 'CLOSED'
    | 'BUSY'
    | 'DENIED'
    | 'NO_ROUTE'
    | 'DNS_FAILED'
    | 'ENOTFOUND'
    | 'IO'
    | 'TIMEOUT'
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
export function createNetbird(options: NetbirdOptions): NetbirdClient
