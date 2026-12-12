// Obsidian-specific view; renderer and input live in the browser-compatible core.
module.exports = function createTerminalViewClass(binding, owner, ItemView) {
  const { mountTerminal } = require(binding.plugin + '/terminal-client.cjs')
  const { createSessionManager } = require(
    binding.plugin + '/terminal-host.cjs',
  )
  return class PottyTerminalView extends ItemView {
    getViewType() {
      return owner.viewType
    }
    getDisplayText() {
      return owner.viewType === 'potty-terminal'
        ? 'Potty terminal'
        : 'Potty diagnostic terminal'
    }
    getIcon() {
      return 'terminal'
    }
    async onOpen() {
      owner.terminals.add(this)
      this.closed = false
      this.screen = mountTerminal(
        this.contentEl,
        (message) => this.session?.send(message) ?? false,
        { fontFamily: owner.getFontFamily?.() },
      )
      const previous = owner.opening
      owner.opening = this.attachSession(previous)
      await owner.opening
    }
    async attachSession(previous) {
      try {
        await previous
        if (owner.unloading) return
        owner.manager ||= createSessionManager(
          binding,
          this.app.vault.adapter.getBasePath(),
          owner.managerOptions,
        )
        const receive = (message) => {
          if (this.closed) return
          if (message.type === 'ready') {
            this.shellPid = message.pid
            this.screen.status(
              'Running · ' +
                (message.shell.mode === 'user'
                  ? 'User shell'
                  : 'Clean environment') +
                ' · ' +
                message.shell.executable +
                ' · pane close detaches',
            )
          }
          if (message.type === 'snapshot') {
            this.latestSnapshot = message.snapshot
            this.screen.render(message.snapshot)
          }
          if (message.type === 'notice') this.screen.status(message.message)
          if (message.type === 'error')
            this.screen.status('Terminal error: ' + message.message)
          if (message.type === 'exit') {
            owner.sessionId = null
            const reason =
              message.message ||
              (message.signal ? 'signal ' + message.signal : message.exitCode)
            this.screen.status(
              'Shell exited (' +
                reason +
                '). Close and reopen to start another.',
            )
          }
          if (message.type === 'closed')
            this.screen.status(
              message.message
                ? 'Stopped: ' + message.message
                : 'Session closed',
            )
        }
        try {
          this.session = await owner.manager.open(
            receive,
            owner.sessionId,
            owner.sessionId ? undefined : owner.getShellProfile?.(),
          )
        } catch (error) {
          if (error.code !== 'NO_SESSION') throw error
          owner.sessionId = null
          this.session = await owner.manager.open(
            receive,
            undefined,
            owner.getShellProfile?.(),
          )
        }
        owner.sessionId = this.session.id
        if (this.closed) await this.session.detach()
        else {
          this.screen.resize()
          this.screen.focus()
        }
      } catch (error) {
        this.screen.status('Terminal refused: ' + error.message)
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
