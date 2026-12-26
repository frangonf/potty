import type { LaunchOptions, Workspace } from '@potty/session'
import type {
  GuestWorkspace,
  NetbirdStatus,
  WorkFile,
} from '@potty/session/guest'

/** A host workspace has no guest controls. */
export type AnyWorkspace = Workspace & Partial<GuestWorkspace>
export type Selection = { id: string; observe: boolean; exited?: boolean }
export type Active = {
  workspace: AnyWorkspace
  host?: boolean
  initial?: Selection
  privateNetwork?: boolean
}
/** Undefined while loading. Null when the peer status is unavailable. */
export type PeerStatus = NetbirdStatus | null | undefined
export type DashboardProps = Active & {
  leave(): void
  restore?(files: WorkFile[]): Promise<AnyWorkspace>
  netbirdStatus?: PeerStatus
}
/** A fixed command in the launch dialog. */
export type Tool = LaunchOptions & { name: string }
