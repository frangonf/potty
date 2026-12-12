import type { Workspace } from './index.mjs'
export interface GuestOptions {
  assets?: string
  distro?: string
  tools?: Array<{ name: string; url: string; sha256: string }>
  memoryMiB?: number
  network?:
    | { kind: 'direct'; endpoint: string }
    | { kind: 'gateway'; endpoint: string; token: string }
  internet?: { hosts: string[] }
  proxy?: { url: string; hosts: string[] }
}
export function createGuest(options?: GuestOptions): Promise<Workspace>
