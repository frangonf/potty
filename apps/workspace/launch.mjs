/** @import { Attachment, Event, LaunchOptions, Listener, Workspace } from '@potty/session' */

// Keep the original attachment between a user launch and the panel's first
// open. A fast task can leave the live session list before React mounts.
/** @param {Workspace} workspace */
export function panelWorkspace(workspace) {
  /** @type {{ channel: Attachment, connect(receive: Listener): void } | undefined} */
  let pending
  async function discard() {
    const unused = pending
    pending = undefined
    await unused?.channel.detach()
  }
  return {
    ...workspace,
    discard,
    /** @param {LaunchOptions} [options] */
    async start(options) {
      await discard()
      /** @type {Map<string, Event>} */
      const events = new Map()
      /** @type {Listener | undefined} */
      let listener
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
    /** @type {Workspace['open']} */
    async open(request, receive) {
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
