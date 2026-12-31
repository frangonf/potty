import type {
  Grid,
  Request,
  ShellProfile,
  Snapshot,
  TerminalInput,
  TerminalResize,
  Transcript,
} from '@potty/protocol'

export type Environment = Record<string, string>
export type Shell = {
  mode: ShellProfile['mode']
  executable: string
  source: string
}

export type PixelSize = { width: number; height: number }

/** One live VT. The Node worker and the browser guest share this contract. */
export type Terminal = {
  feed(data: Uint8Array | string): void
  held?(): boolean
  hasImages?(): boolean
  nextFrame?(): number | undefined
  resize(cols: number, rows: number, cellPixels?: PixelSize): void
  /** Apply controller measurements. Resize the PTY only if its dimensions changed. */
  configure(
    view: TerminalResize,
    resizePty: (pixels?: PixelSize) => boolean | void,
  ): boolean
  snapshot(options?: { includeCells?: boolean }): Snapshot
  readReplies(): Uint8Array
  scroll(delta: number): void
  bottom(): void
  focus(focused: boolean): string
  encodeKey(
    code: string,
    mods?: number,
    text?: string,
    action?: KeyInput['action'],
  ): Uint8Array
  encodeMouse(
    input: Omit<MouseInput, 'type'>,
    options: { geometry: MouseGeometry },
  ): Uint8Array
  paste(text: string): 'pasted' | 'empty' | 'refused'
  dispose(): void
}
export type KeyInput = Extract<TerminalInput, { type: 'key' }>
export type MouseInput = Extract<TerminalInput, { type: 'mouse' }>
export type MouseGeometry = {
  cellWidth: number
  cellHeight: number
  screenWidth: number
  screenHeight: number
}
export type TerminalOptions = Grid & { scrollbackLimit: number }
export type CreateTerminal = (options: TerminalOptions) => Terminal

/** The private launch settings a host sends over the manager's stdin. */
export type Configuration = {
  guarded?: boolean
  directory?: string
  environment?: Environment
  persistent?: boolean
  cleanOnly?: boolean
  tasks?: boolean
  journal?: boolean
  standalone?: boolean
  sessionLimit?: number
}
/** The first line a manager writes to its worker. */
export type WorkerHello = Grid & {
  type: 'hello'
  version: 1
  vault: string
  runId: string
  guarded: boolean
  directory: string
  profile?: ShellProfile
  folder?: string
  argv?: string[]
  capture?: true
  scrollback?: number
  environment?: Environment
}

export type SessionInfo = Grid & {
  id: string
  name: string
  /** Null until the shell has started. */
  pid: number | null
  attached: boolean
  observers: number
  task: boolean
  started: number
  shell?: Shell
}
export type Job = {
  id: string
  name: string
  started: number
  ended: number
  exitCode: number
  signal?: number
  captured?: true
}
export type Overview = {
  sessions: SessionInfo[]
  history: Job[]
  sessionLimit: number
}
/** One saved history line. A missing end means the outcome is unknown. */
export type JournalEntry = {
  id: string
  name: string
  started: number
  task: boolean
  ended?: number
  exitCode?: number
  signal?: number
}

/** A project or vault and its private state directory. */
export type Binding = {
  root: string
  directory: string
  runId: string
  standalone?: boolean
}
export type HostEvent =
  | {
      type: 'ready'
      version: number
      sessionId: string
      pid: number
      shell: Shell
      name: string
      readOnly: boolean
    }
  | {
      type: 'snapshot'
      sessionId: string
      sequence: number
      snapshot: Snapshot
    }
  | { type: 'notice'; sessionId: string; message: string }
  | {
      type: 'exit'
      sessionId: string
      exitCode: number
      signal?: number
      message?: string
    }
  | { type: 'detached'; sessionId: string }
  | { type: 'error'; message: string; code?: string }
  | { type: 'closed'; message?: string }
export type Listener = (event: HostEvent) => void
export type OpenOptions = {
  receiptId?: string
  observe?: boolean
  folder?: string
  name?: string
  argv?: string[]
  capture?: true
  scrollback?: number
}
export type Connection = {
  readonly id: string
  readonly pid: number
  send(message: Request): boolean
  closed: Promise<void>
  detach(): Promise<void>
}
/** A one-shot request. The host opens a connection just for its reply. */
export type Command =
  | { type: 'list' | 'shutdown' }
  | { type: 'transcript'; sessionId: string }
  | { type: 'setSessionLimit'; limit: number }
export type ConnectOptions = {
  guarded?: boolean
  cleanOnly?: boolean
  tasks?: boolean
  journal?: boolean
  sessionLimit?: number
  environment?: Environment
  persistent?: boolean
  existingOnly?: boolean
  runId?: string
  executable?: string
  validateHost?: () => void
}
/** A host's handle on the manager that owns a project's shells. */
export type Manager = {
  open(
    onMessage: Listener,
    sessionId?: string,
    profile?: ShellProfile,
    options?: OpenOptions,
  ): Promise<Connection>
  list(): Promise<SessionInfo[]>
  overview(): Promise<Overview>
  transcript(sessionId: string): Promise<Transcript | null>
  setSessionLimit(limit: number): Promise<number>
  close(): Promise<void>
  stop(): Promise<void>
  owned: boolean
  cleanOnly: boolean
  persistent: boolean
  pid: number | undefined
  readonly runId: string
  closed: Promise<void>
  readonly ended: boolean
}
