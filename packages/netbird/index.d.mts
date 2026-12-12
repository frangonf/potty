export function forgetIdentity(options: {
  name: string
  managementURL?: string
}): Promise<void>
export interface Enrollment {
  setupKey?: string
  deviceLogin?: true
  identity?: { name: string; passphrase: string }
  managementURL?: string
  privateDNS?: { suffix: string; dns: string }[]
  exitNode?: { dns: string }
}
export interface NetbirdOptions extends Enrollment {
  assets: string
  listenPorts?: number[]
  signal?: AbortSignal
  onAuth?: (request: { url: string; code: string; expiresIn: number }) => void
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
export interface NetbirdStatus {
  ip: string
  name: string
  management: boolean
  signal: boolean
  synced: boolean
  peers: number
  connected: number
  /** Present on opt-in. The IP is null until a connected peer owns the default route. */
  exitNode?: {
    ip: string | null
    dns: string
    available: string[]
    active: string | null
    choice?: string | null
  }
  listening?: number[]
  /** Current peer WASM linear memory size in bytes. */
  wasmBytes: number
  subnets: string[]
  ping: null | {
    ip: string
    result: 'waiting' | 'unanswered' | 'reply' | 'failed'
    state:
      'Connected' | 'Connecting' | 'Idle' | 'Absent' | 'Routed' | 'No route'
  }
}
