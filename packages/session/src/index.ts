import wire from '../../protocol/src/wire.ts'
import { projectClient as client } from '../../../apps/web/src/client.ts'
import type { TerminalInput, Snapshot } from '../dist/protocol.mjs'
export type { TerminalInput, Snapshot }
export type {
  CommandStatus,
  Graphics,
  ImageAsset,
  ImagePlacement,
  ImageTile,
} from '../dist/protocol.mjs'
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
export type Overview = {
  sessionLimit?: number
  history?: Array<{
    id: string
    name: string
    started: number
    captured?: true
    ended: number
    exitCode: number
    signal?: number
  }>
  sessions: SessionInfo[]
  project: string
  mode: string
  host?: string
  account?: string
  managerId?: string
  attachOnly?: boolean
  pinnedSessionId?: string
}
export type Event =
  | {
      type: 'ready'
      sessionId: string
      pid: number
      name: string
      readOnly: boolean
      shell?: { executable: string }
    }
  | {
      type: 'snapshot'
      snapshot: Snapshot
      sequence: number
      sessionId: string
    }
  | { type: 'error' | 'notice'; message: string }
  | { type: 'exit'; exitCode: number; signal?: number; message?: string }
export type Listener = (event: Event) => void
export type Action =
  TerminalInput | { type: 'kill' } | { type: 'rename'; name: string }
export type Channel = {
  id: string
  send(event: Action): boolean
  detach(): Promise<void>
}
export type Attachment = Channel & { sessionId: string; readOnly: boolean }
export type Transcript = { text: string; truncated: boolean }
export type LaunchOptions = { name?: string; argv?: string[]; capture?: true }
export type OpenOptions = LaunchOptions & {
  sessionId?: string
  observe?: boolean
  managerId?: string
}
export interface Provider {
  list(): Promise<Overview>
  transcript?(sessionId: string): Promise<Transcript | null>
  open(options: OpenOptions, receive: Listener): Promise<Channel>
  dispose?(): void | Promise<void>
}
export interface Workspace extends Provider {
  transcript(sessionId: string): Promise<Transcript | null>
  open(options: OpenOptions, receive: Listener): Promise<Attachment>
  create(receive: Listener, options?: LaunchOptions): Promise<Attachment>
  start(options?: LaunchOptions): Promise<string>
  attach(id: string, receive: Listener): Promise<Attachment>
  watch(id: string, receive: Listener): Promise<Attachment>
  dispose(): Promise<void>
}

export const projectClient: (
  token: string,
  request?: typeof fetch,
) => Provider = client

// The gateway stays on loopback. A remote host must be forwarded to the same port.

export function hostWorkspace(
  link: string,
  request: typeof fetch = fetch,
): Workspace {
  if (
    typeof link !== 'string' ||
    !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/#[-_a-zA-Z0-9]{43}$/.test(link)
  )
    throw Error('Expected a private Potty loopback link')
  const { origin, hash } = new URL(link)
  return sessions(
    projectClient(hash.slice(1), (path, options) =>
      request(origin + path, options),
    ),
  )
}

const actions = new Set([
  'input',
  'paste',
  'key',
  'mouse',
  'focus',
  'scroll',
  'resize',
  'rename',
  'kill',
])

// A channel is one disposable attachment. Only a session ID can be reattached.

export function sessions(provider: Provider): Workspace {
  const active: Set<Attachment> = new Set()

  const pending: Set<Promise<unknown>> = new Set()

  const releasing: Map<string, Promise<void>> = new Map()

  let closing: Promise<void> | undefined
  function check() {
    if (closing) throw Error('Workspace closed')
  }

  async function connect(
    request: OpenOptions,
    receive: Listener,
  ): Promise<Attachment> {
    check()
    // A handoff can wait for an earlier lease. Keep the provider's target,
    // access and launch arguments independent of edits by the caller.
    if (!wire.isRecord(request)) throw Error('Invalid session options')
    const options = { ...request }
    // Never silently drop a non-enumerable or inherited target or restriction.
    for (const key of [
      'sessionId',
      'observe',
      'managerId',
      'name',
      'argv',
      'capture',
    ])
      if (key in request && !Object.hasOwn(options, key))
        throw Error('Invalid session options')
    const { sessionId: target, observe = false } = options
    if (typeof receive !== 'function') throw Error('Missing listener')
    if (typeof observe !== 'boolean') throw Error('Invalid observation mode')
    if (options.argv !== undefined) {
      wire.validateArgv(options.argv)
      options.argv = [...options.argv]
    }
    if (
      options.capture !== undefined &&
      (options.capture !== true ||
        !options.argv ||
        typeof provider.transcript !== 'function')
    )
      throw Error('Capture requires a supported task')
    if (options.name !== undefined)
      wire.validateRequest({ type: 'rename', name: options.name })
    if (
      options.managerId !== undefined &&
      (typeof options.managerId !== 'string' ||
        !options.managerId ||
        options.managerId.length > 128 ||
        /[\x00-\x1f\x7f]/.test(options.managerId))
    )
      throw Error('Invalid manager launch identity')
    if (
      target !== undefined &&
      (options.argv !== undefined || options.name !== undefined)
    )
      throw Error('Cannot launch while attaching')
    if (target !== undefined || observe)
      wire.validateRequest({ type: 'attach', sessionId: target })
    if (target && releasing.has(target)) {
      await releasing.get(target)
      check()
    }
    // The provider calls the listener before open resolves.
    let id = undefined as string | undefined

    let lease: Attachment | undefined
    let ended = false,
      readOnly = observe,
      sequence = 0
    const channel = await provider.open(options, (m) => {
      if (closing || ended) return
      if (m.type === 'ready') {
        if (id || (target && m.sessionId !== target))
          throw Error('Unexpected session')
        wire.validateRequest({ type: 'attach', sessionId: m.sessionId })
        id = m.sessionId
        readOnly = observe || m.readOnly === true
      } else if (m.type === 'snapshot') {
        if (
          !id ||
          m.sessionId !== id ||
          !Number.isSafeInteger(m.sequence) ||
          m.sequence <= sequence
        )
          throw Error('Invalid snapshot sequence')
        wire.validateSnapshot(m.snapshot)
        sequence = m.sequence
      }
      if (m.type === 'error' || m.type === 'exit') {
        ended = true
        if (lease) active.delete(lease)
      }
      receive(m)
    })
    if (closing || !id) {
      await channel.detach()
      throw Error('Session unavailable')
    }
    const sessionId = id

    let release: Promise<void> | undefined

    const attachment: Attachment = {
      sessionId,
      id: channel.id,
      readOnly,
      send(event) {
        if (ended || closing || readOnly) return false
        wire.validateRequest(event)
        if (!actions.has(event.type)) throw Error('Invalid session action')
        return channel.send(event)
      },
      detach() {
        if (release) return release
        if (ended) return Promise.resolve()
        ended = true
        active.delete(attachment)
        release = Promise.resolve()
          .then(() => channel.detach())
          .finally(() => {
            if (releasing.get(sessionId) === release)
              releasing.delete(sessionId)
          })
        if (!readOnly) releasing.set(sessionId, release)
        track(release)
        return release
      },
    }
    lease = attachment
    if (!ended) active.add(attachment)
    return attachment
  }

  function track<T>(promise: Promise<T>) {
    pending.add(promise)
    const done = () => pending.delete(promise)
    promise.then(done, done)
    return promise
  }

  function open(options: OpenOptions, receive: Listener) {
    return track(connect(options, receive))
  }
  return {
    async list() {
      check()
      return provider.list()
    },
    async transcript(sessionId) {
      check()
      wire.validateRequest({ type: 'transcript', sessionId })
      if (typeof provider.transcript !== 'function')
        throw Error('Transcripts unavailable')
      const result = await provider.transcript(sessionId)
      check()
      wire.validateTranscript(result)
      return result
    },
    open,
    create: (receive, options = {}) => open(options, receive),
    async start(options = {}) {
      const lease = await open(options, () => {})
      await lease.detach()
      return lease.sessionId
    },
    attach: (sessionId, receive) => open({ sessionId }, receive),
    watch: (sessionId, receive) => open({ sessionId, observe: true }, receive),
    dispose() {
      return (closing ??= Promise.resolve().then(async () => {
        await Promise.allSettled([
          ...pending,
          ...[...active].map((lease) => lease.detach()),
        ])
        await provider.dispose?.()
      }))
    },
  }
}

export {
  agentSession,
  type AgentInput,
  type AgentRequest,
  type AgentSession,
  type AgentSessionOptions,
} from './agent.ts'

export {
  createGraphicsRenderer,
  type GraphicsRenderer,
  keyEvent,
  openTerminal,
  type KeyInput,
  type TerminalHandle,
  type TerminalView,
} from './terminal.ts'
