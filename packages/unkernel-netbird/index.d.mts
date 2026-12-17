/// <reference lib="esnext.disposable" />
import type { GuestSocket, NetBackend } from 'unkernel/web'
import type { NetbirdClient, NetbirdStatus } from '@potty/netbird'
export interface NetbirdBackend extends NetBackend {
  status(): Promise<NetbirdStatus>
  close(): Promise<void>
}
export function publishGuest(
  peer: NetbirdClient,
  vm: {
    connect(
      port: number,
      options: { signal: AbortSignal; timeout: number },
    ): Promise<GuestSocket>
  },
  rule: { port: number; guestPort: number },
): Promise<{ close(): Promise<void>; closed: Promise<void> }>
export function netbirdBackend(
  peer: NetbirdClient,
  options?: { owned?: boolean },
): NetbirdBackend
