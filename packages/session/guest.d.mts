import type { Workspace } from './index.mjs'
export interface GuestOptions {
  assets?: string
  distro?: string
  memoryMiB?: number
  proxy?: { url: string; hosts: string[] }
}
export function createGuest(options?: GuestOptions): Promise<Workspace>
