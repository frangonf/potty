import type {
  Attachment,
  Event,
  LaunchOptions,
  OpenOptions,
  Listener,
  Workspace,
} from '@potty/session'

// Keep the original attachment between a user launch and the panel's first
// open. A fast task can leave the live session list before React mounts.

export function panelWorkspace(workspace: Workspace) {
  let pending:
    { channel: Attachment; connect(receive: Listener): void } | undefined
  async function discard() {
    const unused = pending
    pending = undefined
    await unused?.channel.detach()
  }
  return {
    ...workspace,
    discard,

    async start(options?: LaunchOptions) {
      await discard()

      const events: Map<string, Event> = new Map()

      let listener: Listener | undefined
      const channel = await workspace.create((event) => {
        if (listener) listener(event)
        // Snapshots are complete screens. Keep just the latest of each kind.
        else events.set(event.type, event)
      }, options)
      pending = {
        channel,
        connect(receive) {
          listener = receive
          for (const event of events.values()) receive(event)
          events.clear()
        },
      }
      return channel.sessionId
    },

    async open(request: OpenOptions, receive: Listener) {
      if (!pending) return workspace.open(request, receive)
      if (request.observe || request.sessionId !== pending.channel.sessionId) {
        await discard()
        return workspace.open(request, receive)
      }
      const { channel, connect } = pending
      pending = undefined
      try {
        connect(receive)
        return channel
      } catch (error) {
        await channel.detach()
        throw error
      }
    },
  }
}
