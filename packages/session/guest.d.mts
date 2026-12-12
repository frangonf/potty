import type { Workspace } from './index.mjs'
export interface GuestOptions {
  /** Cancel a pending startup. Dispose the workspace once it has started. */
  signal?: AbortSignal
  assets?: string
  distro?: string
  tools?: Array<{ name: string; url: string; sha256: string }>
  memoryMiB?: number
  network?:
    | { kind: 'direct'; endpoint: string }
    | { kind: 'gateway'; endpoint: string; token: string }
  /** Requires the optional NetBird assets. Supply a one-off setup key at runtime. */
  netbird?: { setupKey: string; managementURL?: string }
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
  ping: null | {
    ip: string
    result: 'waiting' | 'unanswered' | 'reply' | 'failed'
    state: 'Connected' | 'Connecting' | 'Idle' | 'Absent'
  }
}
export interface GuestWorkspace extends Workspace {
  /** Present for NetBird guests. Reports the latest guest ping without sending another. */
  netbirdStatus?(): Promise<NetbirdStatus>
}
export function createGuest(options?: GuestOptions): Promise<GuestWorkspace>
