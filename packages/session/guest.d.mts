import type {
  Enrollment,
  NetbirdStatus,
  DeviceChallenge,
} from './dist/netbird.mjs'
export type {
  Enrollment,
  NetbirdStatus,
  DeviceChallenge,
} from './dist/netbird.mjs'
import type { Workspace } from './index.mjs'
export function forgetIdentity(options: {
  name: string
  managementURL?: string
}): Promise<void>
export interface GuestOptions {
  /** Cancel a pending startup. Dispose the workspace once it has started. */
  signal?: AbortSignal
  onNetbirdAuth?: (request: DeviceChallenge) => void
  assets?: string
  /** A range-readable URL or a small image downloaded and verified before enrollment. */
  distro?: string | { url: string; sha256: string }
  tools?: Array<{ name: string; url: string; sha256: string }>
  memoryMiB?: number
  /** Maximum concurrent sessions, 1–8. Defaults to four. */
  sessionLimit?: number
  network?:
    | { kind: 'direct'; endpoint: string }
    | { kind: 'gateway'; endpoint?: string; token: string }
  /** Requires the optional NetBird assets. */
  netbird?: Enrollment & { publish?: { port: number; guestPort: number }[] }
  internet?: { hosts: string[] }
  proxy?: { url: string; hosts: string[] }
}
export interface GuestWorkspace extends Workspace {
  /** Change admission without ending existing sessions. */
  setSessionLimit(limit: number): Promise<number>
  /** Choose a distributed exit, or pass null to stop public access. */
  selectNetbirdExit?(id: string | null): Promise<void>
  /** Reports the latest guest ping without sending another. */
  netbirdStatus?(): Promise<NetbirdStatus>
  onNetbirdStatus?(listener: (status: NetbirdStatus | null) => void): () => void
}
export function createGuest(options?: GuestOptions): Promise<GuestWorkspace>
