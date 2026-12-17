import { mountTerminal } from './core.mjs'
/** @import { Channel, OpenOptions, Provider } from '../../packages/session/index.mjs' */
/** @import { Appearance, Screen } from '../../packages/client-core/src/index.ts' */

// A host supplies the transport. No credential or session output goes in attributes.
export class PottyTerminal extends HTMLElement {
  /** @type {Screen | null} */
  view = null
  /** @type {Channel | null} */
  channel = null
  /**
   * @param {Provider} client
   * @param {OpenOptions} [options]
   * @param {Appearance} [appearance]
   */
  async connect(client, options = {}, appearance = {}) {
    await this.disconnect()
    if (!this.isConnected) return
    const view = (this.view = mountTerminal(
      this,
      (m) => this.channel?.send(m) ?? false,
      appearance,
    ))
    const channel = await client.open(options, (m) => {
      if (this.view !== view) return
      if (m.type === 'snapshot') view.render(m.snapshot)
      if (m.type === 'ready')
        view.status(m.name + (m.readOnly ? ' · watching' : ' · connected'))
      if (m.type === 'error') view.status(m.message)
      if (m.type === 'exit') view.status('Exited · ' + m.exitCode)
      this.dispatchEvent(new CustomEvent('potty-message', { detail: m }))
    })
    if (this.view !== view) return channel.detach()
    this.channel = channel
    view.resize()
    view.focus()
  }
  async disconnect() {
    this.view?.dispose()
    this.view = null
    const channel = this.channel
    this.channel = null
    await channel?.detach()
  }
  disconnectedCallback() {
    void this.disconnect().catch(() => {})
  }
}
customElements.define('potty-terminal', PottyTerminal)
