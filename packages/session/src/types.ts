// Internal contracts between the guest client, its worker and the PTY provider.
import type { KernelHandle, Pty } from 'unkernel/web'
import type { CreateTerminal } from '../../sidecar/src/types.ts'
import type { NetbirdStatus } from '../dist/netbird.mjs'
import type { Action, OpenOptions, Overview, Event, Listener } from './index.ts'
import type { ReviewEgressEndpoint, PortRequest } from './review-types.ts'
import type { guestOptions } from './options.ts'
import type { GuestRecipeResult, WorkFile } from './guest.ts'
import type { Submission } from './command-pty.ts'
import type { ShellReport } from './command-stream.ts'

export type GuestConfig = ReturnType<typeof guestOptions> & {
  commandShell?: true
}
export type Machine = Pick<KernelHandle, 'vsock' | 'spawn' | 'exec'>
export type GuestPty = Pick<
  Pty,
  'pid' | 'output' | 'ended' | 'write' | 'resize' | 'close'
>
export type ProviderOptions = {
  spawn(options: {
    cols: number
    rows: number
    argv?: string[]
  }): Promise<GuestPty>
  createTerminal: CreateTerminal
  /** Optional framing for a dedicated interactive command shell. */
  filterOutput?(
    chunk: Uint8Array,
    write: (data: Uint8Array) => void,
    frame: () => void,
  ): void
  project: string
  shutdown?(): Promise<void>
  initialSize?: { cols: number; rows: number }
  sessionLimit?: number
}
type WithoutSession<E> = E extends { sessionId: string }
  ? Omit<E, 'sessionId'>
  : E
/** An event before the provider adds its session ID. */
export type SessionEvent = WithoutSession<Event>
export type Viewer = { receive: Listener }

// Arguments after the method name are the viewer key and optional payload.
type GuestOperations = {
  recipe(
    key: number,
    run: {
      assets: string
      recipe: 'cmp' | 'sort' | 'filter'
      files: WorkFile[]
    },
  ): GuestRecipeResult
  readWorkFiles(key: number, paths: string[]): WorkFile[]
  boot(key: number, config: GuestConfig): string | undefined
  pairIroh(key: number, id: string): void
  serveApp(key: number, port: MessagePort): void
  resetApp(): void
  reviewEgress(key: number, endpoint: ReviewEgressEndpoint): void
  reviewListPorts(): number[]
  reviewUnavailable(): string[]
  reviewServePort(key: number, request: PortRequest): void
  reviewReleasePort(key: number): void
  reviewServe(
    key: number,
    endpoint: { service: string; channel: MessagePort },
  ): void
  reviewSocket(
    key: number,
    socket: {
      service: string
      path: string
      protocols: string[]
      channel: MessagePort
    },
  ): void
  reviewSocketClose(key: number): void
  reviewReset(): void
  reviewRestart(key: number, name: string): void | 'unavailable'
  reviewWrite(key: number, file: WorkFile): void
  reviewFiles(): WorkFile[]
  open(key: number, options: OpenOptions): string
  detach(key: number): void
  send(key: number, event: Action): void
  commandInput(
    key: number,
    payload: { ordinal: number; event: Action },
  ): boolean
  command(key: number, request: Submission): ShellReport
  list(): Overview
  dispose(): void
  setSessionLimit(key: number, limit: number): number
  selectNetbirdExit(key: number, id: string | null): void
  netbirdStatus(): NetbirdStatus
  observeNetbird(key: number, enabled: boolean): void
}
export type GuestCalls = {
  [M in keyof GuestOperations]: Parameters<GuestOperations[M]>
}
export type GuestResults = {
  [M in keyof GuestOperations]: ReturnType<GuestOperations[M]>
}
export type GuestRequest =
  | {
      [M in keyof GuestCalls]: {
        method: M
        key: GuestCalls[M][0]
        payload: GuestCalls[M][1]
        request: number
      }
    }[keyof GuestCalls]
  | { method: 'ack'; key: number; payload?: undefined; request?: undefined }
