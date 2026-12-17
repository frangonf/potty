// Internal contracts between the guest client, its worker and the PTY provider.
import type { KernelHandle, Pty } from 'unkernel/web'
import type { CreateTerminal } from '../../sidecar/src/types.ts'
import type { Event, Listener } from '../index.mjs'
import type { guestOptions } from './options.ts'

export type GuestConfig = ReturnType<typeof guestOptions>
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
  project: string
  shutdown?(): Promise<void>
  sessionLimit?: number
}
type WithoutSession<E> = E extends { sessionId: string }
  ? Omit<E, 'sessionId'>
  : E
/** An event before the provider adds its session ID. */
export type SessionEvent = WithoutSession<Event>
export type Viewer = { receive: Listener }
