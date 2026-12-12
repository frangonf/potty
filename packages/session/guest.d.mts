import type { Workspace } from './index.mjs'
export interface GuestOptions {
  assets?: string
  distro?: string
  tools?: Array<{ name: string; url: string; sha256: string }>
  memoryMiB?: number
  proxy?: { url: string; hosts: string[] }
}
export function createGuest(options?: GuestOptions): Promise<Workspace>
