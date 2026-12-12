import type { TerminalInput, Snapshot } from './dist/protocol.mjs'
export type { TerminalInput, Snapshot }
export type SessionInfo = {
  id: string
  name: string
  pid: number | null
  attached: boolean
  observers: number
  cols: number
  rows: number
  task?: boolean
}
export function hostWorkspace(link: string, request?: typeof fetch): Workspace
export type Overview = {
  history?: Array<{
    id: string
    name: string
    started: number
    ended: number
    exitCode: number
    signal?: number
  }>
  sessions: SessionInfo[]
  project: string
  mode: string
}
export type Event =
  | {
      type: 'ready'
      sessionId: string
      pid: number
      name: string
      readOnly: boolean
    }
  | {
      type: 'snapshot'
      snapshot: Snapshot
      sequence: number
      sessionId: string
    }
  | { type: 'error' | 'notice'; message: string }
  | { type: 'exit'; exitCode: number; signal?: number }
export type Listener = (event: Event) => void
export type Action =
  TerminalInput | { type: 'kill' } | { type: 'rename'; name: string }
export type Channel = {
  id: string
  send(event: Action): boolean
  detach(): Promise<void>
}
export type Attachment = Channel & { sessionId: string; readOnly: boolean }
export type LaunchOptions = { name?: string; argv?: string[] }
export type OpenOptions = LaunchOptions & {
  sessionId?: string
  observe?: boolean
}
export interface Provider {
  list(): Promise<Overview>
  open(options: OpenOptions, receive: Listener): Promise<Channel>
  dispose?(): void | Promise<void>
}
export interface Workspace extends Provider {
  open(options: OpenOptions, receive: Listener): Promise<Attachment>
  create(receive: Listener, options?: LaunchOptions): Promise<Attachment>
  start(options?: LaunchOptions): Promise<string>
  attach(id: string, receive: Listener): Promise<Attachment>
  watch(id: string, receive: Listener): Promise<Attachment>
  dispose(): Promise<void>
}
export function sessions(provider: Provider): Workspace
export function projectClient(token: string, request?: typeof fetch): Provider
