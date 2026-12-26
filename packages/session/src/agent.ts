import wire from '../../protocol/src/wire.ts'
import type { Action, Listener, Workspace } from './index.ts'

export type AgentRequest = {
  readonly sessionId: string
  readonly type: 'command' | 'text'
  readonly text: string
}

export type AgentSessionOptions = {
  sessionId: string
  receive: Listener
  approve(
    request: AgentRequest,
    signal: AbortSignal,
  ): boolean | Promise<boolean>
}

/** The only handle to pass to an agent. Revocation is permanent. */
export type AgentInput = {
  /** Propose a single line followed by Enter. */
  command(text: string): Promise<boolean>
  /** Propose a single line without submitting it. */
  text(text: string): Promise<boolean>
}

export type AgentSession = {
  readonly sessionId: string
  readonly control: 'human' | 'agent' | 'closed'
  send(action: Action): boolean
  grant(): AgentInput
  takeOver(): void
  detach(): Promise<void>
}

/** Share one existing terminal attachment. The human starts in control. */
export async function agentSession(
  workspace: Workspace,
  { sessionId, receive, approve }: AgentSessionOptions,
): Promise<AgentSession> {
  // A missing ID must not turn an attach into an implicit shell launch.
  wire.validateRequest({ type: 'attach', sessionId })
  if (typeof approve !== 'function' || typeof receive !== 'function')
    throw Error('Expected an approver and a session listener')

  let closed = false
  let current: AgentInput | undefined
  let pending: AbortController | undefined

  function takeOver() {
    current = undefined
    const request = pending
    pending = undefined
    request?.abort()
  }
  function close() {
    closed = true
    takeOver()
  }

  const attachment = await workspace.attach(sessionId, (event) => {
    if (event.type === 'exit' || event.type === 'error') close()
    receive(event)
  })
  if (attachment.readOnly) {
    await attachment.detach()
    throw Error('Session control unavailable')
  }

  async function propose(
    owner: AgentInput,
    type: AgentRequest['type'],
    text: string,
  ) {
    if (owner !== current || pending) return false
    if (
      typeof text !== 'string' ||
      !text ||
      text.length > 4096 ||
      /[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u.test(text) ||
      new TextEncoder().encode(text).length > 4096
    )
      throw Error(
        'Expected a single line of up to 4096 UTF-8 bytes without controls',
      )

    const request = new AbortController()
    pending = request
    const { signal } = request
    const cancelled = new Promise<false>((resolve) =>
      signal.addEventListener('abort', () => resolve(false), { once: true }),
    )
    try {
      const accepted = await Promise.race([
        approve(Object.freeze({ sessionId, type, text }), signal),
        cancelled,
      ])
      // Control may have changed twice while the approval was pending.
      if (accepted !== true || current !== owner) return false
      return attachment.send({
        type: 'input',
        text: type === 'command' ? text + '\r' : text,
      })
    } finally {
      if (pending === request) pending = undefined
    }
  }

  return {
    sessionId,
    get control() {
      return closed ? 'closed' : current ? 'agent' : 'human'
    },
    send(action) {
      return !closed && !current && attachment.send(action)
    },
    grant() {
      if (closed || current) throw Error('Human control required')
      const owner: AgentInput = {
        command: (text) => propose(owner, 'command', text),
        text: (text) => propose(owner, 'text', text),
      }
      current = owner
      return owner
    },
    takeOver,
    detach() {
      close()
      return attachment.detach()
    },
  }
}
