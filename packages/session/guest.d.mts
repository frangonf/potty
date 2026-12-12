import type { Workspace } from './index.mjs'
export function forgetIdentity(options: {
  name: string
  managementURL?: string
}): Promise<void>
export interface GuestOptions {
  /** Cancel a pending startup. Dispose the workspace once it has started. */
  signal?: AbortSignal
  onNetbirdAuth?: (request: {
    url: string
    code: string
    expiresIn: number
  }) => void
  assets?: string
  /** A range-readable URL or a small image downloaded and verified before enrollment. */
  distro?: string | { url: string; sha256: string }
  tools?: Array<{ name: string; url: string; sha256: string }>
  memoryMiB?: number
  network?:
    | { kind: 'direct'; endpoint: string }
    | { kind: 'gateway'; endpoint: string; token: string }
  /** Requires the optional NetBird assets. Supply a one-off setup key at runtime. */
  netbird?: {
    publish?: { port: number; guestPort: number }[]
    setupKey?: string
    deviceLogin?: true
    identity?: { name: string; passphrase: string }
    managementURL?: string
    /** Allow public IPv4 via an active NetBird default route. Supply a public IPv4 resolver. */
    privateDNS?: { suffix: string; dns: string }[]
    exitNode?: { dns: string }
  }
  internet?: { hosts: string[] }
  proxy?: { url: string; hosts: string[] }
}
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
export interface GuestWorkspace extends Workspace {
  /** Present for NetBird guests. Reports the latest guest ping without sending another. */
  selectNetbirdExit?(id: string | null): Promise<void>
  netbirdStatus?(): Promise<NetbirdStatus>
  onNetbirdStatus?(listener: (status: NetbirdStatus | null) => void): () => void
}
export function createGuest(options?: GuestOptions): Promise<GuestWorkspace>
