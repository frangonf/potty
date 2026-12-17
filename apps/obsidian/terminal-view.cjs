// Obsidian-specific view; renderer and input live in the browser-compatible core.
/** @import { Connection, Listener, Manager } from '../../packages/sidecar/src/types.ts' */
/** @import { Screen } from '@potty/client-core' */
/** @import { Snapshot } from '@potty/protocol' */
/** @import { Api, PluginBinding, PottyPlugin, TerminalViewClass } from './src/types.ts' */

/**
 * @param {PluginBinding} binding
 * @param {PottyPlugin} owner
 * @param {Api['ItemView']} ItemView
 * @returns {TerminalViewClass}
 */
module.exports = function createTerminalViewClass(binding, owner, ItemView) {
  /** @type {typeof import('../../packages/client-core/terminal.cjs')} */
  const { mountTerminal } = require(binding.plugin + '/terminal-client.cjs')
  /** @type {typeof import('./terminal-host.cjs')} */
  const { createSessionManager } = require(
    binding.plugin + '/terminal-host.cjs',
  )
  return class PottyTerminalView extends ItemView {
    closed = false
    exited = false
    failed = false
    taking = false
    readOnly = false
    /** @type {number | undefined} */
    shellPid
    /** @type {string | undefined} */
    sessionName
    /** @type {Snapshot | undefined} */
    latestSnapshot
    /** @type {Connection | undefined} */
    session
    /** @type {Screen | undefined} */
    screen
    getViewType() {
      return owner.viewType
    }
    getDisplayText() {
      return (
        this.sessionName ||
        (owner.viewType === 'potty-terminal'
          ? 'Potty terminal'
          : 'Potty diagnostic terminal')
      )
    }
    getIcon() {
      return 'terminal'
    }
    async onOpen() {
      owner.terminals.add(this)
      this.closed = false
      this.screen = mountTerminal(
        this.contentEl,
        (message) =>
          this.readOnly ? false : (this.session?.send(message) ?? false),
        { fontFamily: owner.getFontFamily?.(), ...owner.appearance?.() },
      )
      const previous = owner.opening
      owner.opening = this.attachSession(previous)
      await owner.opening
    }
    async takeControl() {
      const { session } = this
      if (!session || this.closed || !this.readOnly || this.taking) return
      this.taking = true
      try {
        const { id } = session
        await session.detach()
        if (this.closed) return
        owner.requests?.set(this.leaf, { id })
        await this.attachSession()
      } finally {
        this.taking = false
      }
    }
    /** @param {Promise<void>} [previous] */
    async attachSession(previous) {
      try {
        await previous
        if (owner.unloading) return
        const manager = /** @type {Manager} */ (
          owner.getManager?.() ||
            owner.manager ||
            createSessionManager(
              binding,
              this.app.vault.adapter.getBasePath(),
              owner.managerOptions,
            )
        )
        owner.manager = manager
        const request = owner.requests?.get(this.leaf) || {}
        owner.requests?.delete(this.leaf)
        const detached =
          request.fresh || request.id
            ? null
            : (await manager.list()).find((s) => !s.attached && s.pid)
        const id = request.id || detached?.id
        const options = {
          observe: !!request.observe,
          folder: request.folder,
          scrollback: Number(owner.settings?.scrollback ?? 5000),
        }
        /** @type {Listener} */
        const receive = (message) => {
          if (this.closed) return
          if (message.type === 'ready') {
            this.failed = false
            this.readOnly = message.readOnly === true
            this.shellPid = message.pid
            this.sessionName = message.name
            this.screen?.status(
              (this.readOnly ? 'Watching · input disabled · ' : 'Running · ') +
                (message.shell.mode === 'user'
                  ? 'User shell'
                  : 'Clean environment') +
                ' · ' +
                message.shell.executable +
                ' · pane close detaches · ' +
                (manager.persistent ? 'persistent' : 'foreground'),
            )
          }
          if (message.type === 'snapshot') {
            this.latestSnapshot = message.snapshot
            this.screen?.render(message.snapshot)
          }
          if (message.type === 'notice') this.screen?.status(message.message)
          if (message.type === 'error') {
            this.failed = true
            this.screen?.status('Terminal error: ' + message.message)
          }
          if (message.type === 'exit') {
            this.exited = true
            const reason =
              message.message ||
              (message.signal ? 'signal ' + message.signal : message.exitCode)
            this.screen?.status(
              'Shell exited (' +
                reason +
                '). Close and reopen to start another.',
            )
          }
          if (message.type === 'closed' && !this.exited && !this.failed)
            this.screen?.status(
              message.message
                ? 'Stopped: ' + message.message
                : 'Session closed',
            )
        }
        try {
          this.session = await manager.open(
            receive,
            id,
            id ? undefined : owner.getShellProfile?.(),
            options,
          )
        } catch (error) {
          if (error.code === 'BUSY' && id && !options.observe) {
            this.session = await manager.open(receive, id, undefined, {
              observe: true,
            })
          } else {
            if (request.id || error.code !== 'NO_SESSION') throw error
            this.session = await manager.open(
              receive,
              undefined,
              owner.getShellProfile?.(),
              options,
            )
          }
        }
        this.leaf?.updateHeader?.()
        if (this.closed) await this.session.detach()
        else {
          this.screen?.resize()
          this.screen?.focus()
        }
      } catch (error) {
        this.screen?.status('Terminal refused: ' + error.message)
      }
    }
    async onClose() {
      this.closed = true
      owner.terminals.delete(this)
      this.screen?.dispose()
      await this.session?.detach()
    }
  }
}
