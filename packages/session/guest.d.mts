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
export function createGuest(options?: GuestOptions): Promise<Workspace>
