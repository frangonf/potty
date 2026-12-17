export interface Enrollment {
  setupKey?: string
  deviceLogin?: true
  identity?: { name: string; passphrase: string }
  managementURL?: string
  privateDNS?: { suffix: string; dns: string }[]
  exitNode?: { dns: string }
}

export type DeviceChallenge = { url: string; code: string; expiresIn: number }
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
    available?: string[]
    active?: string | null
    choice?: string | null
  }
  listening?: number[]
  /** Current peer WASM linear memory size in bytes. */
  wasmBytes?: number
  subnets?: string[]
  ping: null | {
    ip: string
    result: 'waiting' | 'unanswered' | 'reply' | 'failed'
    state:
      'Connected' | 'Connecting' | 'Idle' | 'Absent' | 'Routed' | 'No route'
  }
}
