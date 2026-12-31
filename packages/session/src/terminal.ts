import { deliver } from '../../../apps/web/src/frames.ts'
import core from '../../client-core/src/terminal.ts'
import type {
  Action,
  Event,
  Listener,
  OpenOptions,
  Snapshot,
  TerminalInput,
  Workspace,
} from './index.ts'

/** Keyboard data accepted by the browser renderer, without a DOM dependency. */
export type KeyInput = {
  key: string
  code?: string
  keyCode?: number
  repeat?: boolean
  isComposing?: boolean
  shiftKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  metaKey?: boolean
  getModifierState?(key: string): boolean
}
export const keyEvent: (
  event: KeyInput,
) => Extract<TerminalInput, { type: 'key' }> | null = core.keyEvent

// Session types also serve consumers whose only library is `webworker`.
type Canvas = typeof globalThis extends {
  HTMLCanvasElement: { prototype: infer Element }
}
  ? Element
  : never

/** Draw pixels below and above a transparent text grid without a second controller. */
export interface GraphicsRenderer {
  /** Supply same-sized canvases spanning exactly the cell grid. Includes explicit cell backgrounds. */
  render(snapshot: Snapshot, foreground?: string): void
  dispose(): void
}

export const createGraphicsRenderer: (
  underlay: Canvas,
  overlay: Canvas,
) => GraphicsRenderer = core.createGraphicsRenderer

// Preserve immutable tiles across renderer handoffs. Structured cloning
// multi-megabyte strings every frame would defeat the transport cache.
function copy(event: Event): Event {
  return event.type === 'snapshot' && event.snapshot.graphics
    ? deliver(event)
    : structuredClone(event)
}

export interface TerminalView {
  readonly sessionId: string
  readonly readOnly: boolean
  /** Present while a structured command can receive input. Check before sending deferred input. */
  readonly commandId?: string
  send(input: TerminalInput): boolean
  /** Synchronously replay ready, the latest screen and any final event. */
  subscribe(listener: Listener): () => void
}

export interface TerminalHandle extends TerminalView {
  /** Revoke every view and release this attachment. The workspace stays open. */
  detach(): Promise<void>
}

/** One attachment shared by replaceable renderers. Only the owner detaches it. */
export async function openTerminal(
  workspace: Workspace,
  options: OpenOptions = {},
): Promise<TerminalHandle> {
  const { sessionId: requested, observe } = options
  const views = new Set<Listener>()
  let ready: Event | undefined
  let frame: Event | undefined
  let end: Event | undefined
  let release: Promise<void> | undefined

  // A listener can send input, causing synchronous events during delivery or
  // replay. Finish the current delivery first. Retain at most one pending
  // event of each kind, including only the newest complete snapshot.
  const pending: Event[] = []
  let delivering = false
  let revoked = false
  function flush() {
    if (delivering) return
    delivering = true
    try {
      while (pending.length) {
        const event = pending.shift()!
        if (event.type === 'ready') ready = event
        if (event.type === 'snapshot') frame = event
        if (event.type === 'exit' || event.type === 'error') end = event
        for (const view of [...views]) {
          if (!views.has(view)) continue
          try {
            view(event)
          } catch {
            // A broken renderer must not end the underlying PTY or its peers.
            views.delete(view)
            console.error('Potty removed a failing terminal listener')
          }
        }
        if (end) views.clear()
      }
    } finally {
      delivering = false
    }
  }

  // A short-lived command can deliver its final frame before open resolves.
  const channel = await workspace.open(options, (event) => {
    if (revoked) return
    // A renderer can reenter during replay. Revoke at receipt, while
    // letting the final queued frame reach subscribers before the end.
    if (event.type === 'exit' || event.type === 'error') revoked = true
    const previous = pending.findIndex((e) => e.type === event.type)
    if (previous !== -1) pending.splice(previous, 1)
    pending.push(copy(event))
    flush()
  })
  if (
    !ready ||
    ready.type !== 'ready' ||
    ready.sessionId !== channel.sessionId ||
    (requested !== undefined && requested !== channel.sessionId)
  ) {
    await channel.detach()
    throw Error('Missing matching terminal identity')
  }
  const readOnly = observe === true || channel.readOnly || ready.readOnly
  ready.readOnly = readOnly
  return {
    sessionId: channel.sessionId,
    readOnly,
    send(input: Action) {
      if (readOnly || revoked) return false
      const event = { ...input }
      if (event.type === 'kill' || event.type === 'rename') return false
      return channel.send(event)
    },
    subscribe(listener) {
      if (typeof listener !== 'function')
        throw Error('Missing terminal listener')
      if (release) return () => {}
      if (views.size >= 8) throw Error('Too many terminal listeners')
      // Every subscription owns its callback identity and event payloads.
      const view: Listener = (event) => listener(copy(event))
      const busy = delivering
      delivering = true
      try {
        if (!end) views.add(view)
        for (const event of [ready, frame, end]) {
          if (release) break
          if (event) view(event)
        }
      } catch (error) {
        views.delete(view)
        throw error
      } finally {
        delivering = busy
        flush()
      }
      return () => {
        views.delete(view)
      }
    },
    detach() {
      if (!release) {
        revoked = true
        views.clear()
        pending.length = 0
        ready = frame = end = undefined
        release = channel.detach()
      }
      return release
    },
  }
}
