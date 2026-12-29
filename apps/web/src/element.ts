import { mountTerminal } from './core.mjs'
import type {
  Channel,
  OpenOptions,
  Provider,
} from '../../../packages/session/src/index.ts'
import type {
  Appearance,
  Screen,
} from '../../../packages/client-core/src/index.ts'

// A host supplies the transport. No credential or session output goes in attributes.
export class PottyTerminal extends HTMLElement {
  view: Screen | null = null

  channel: Channel | null = null

  sentInput = false

  async connect(
    client: Provider,
    options: OpenOptions = {},
    appearance: Appearance = {},
  ) {
    await this.disconnect()
    if (!this.isConnected) return
    let snapshotReceived = false
    let readOnly = options.observe === true
    this.sentInput = false
    const view = (this.view = mountTerminal(
      this,
      (m) => {
        if (this.view !== view || !this.channel || readOnly) return false
        if (!snapshotReceived && m.type !== 'resize') return false
        if (m.type !== 'resize' && m.type !== 'focus') this.sentInput = true
        return this.channel.send(m)
      },
      appearance,
    ))
    const channel = await client.open(options, (m) => {
      if (this.view !== view) return
      if (m.type === 'snapshot') {
        const first = !snapshotReceived
        snapshotReceived = true
        view.render(m.snapshot)
        if (first && !readOnly) view.focus()
      }
      if (m.type === 'ready') {
        readOnly = readOnly || m.readOnly
        view.status(
          m.name +
            (readOnly ? ' · watching' : ' · connected · waiting for screen'),
        )
      }
      if (m.type === 'error') {
        this.channel = null
        view.status(m.message)
      }
      if (m.type === 'exit') {
        this.channel = null
        view.status(m.signal ? 'Signal ' + m.signal : 'Exited · ' + m.exitCode)
      }
      this.dispatchEvent(new CustomEvent('potty-message', { detail: m }))
    })
    if (this.view !== view) return channel.detach()
    this.channel = channel
    if (!readOnly) view.resize()
  }
  async disconnect() {
    this.view?.dispose()
    this.view = null
    this.sentInput = false
    const channel = this.channel
    this.channel = null
    await channel?.detach()
  }
  disconnectedCallback() {
    void this.disconnect().catch(() => {})
  }
}
customElements.define('potty-terminal', PottyTerminal)
