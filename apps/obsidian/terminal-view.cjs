// Obsidian-specific view; renderer and input live in the browser-compatible core.
module.exports = function createTerminalViewClass(binding, owner, ItemView) {
  const { mountTerminal } = require(binding.plugin + '/terminal-client.cjs')
  const { startSession } = require(binding.plugin + '/terminal-host.cjs')
  return class PottyTerminalView extends ItemView {
    getViewType() {
      return 'potty-test-terminal'
    }
    getDisplayText() {
      return 'Potty terminal'
    }
    getIcon() {
      return 'terminal'
    }
    async onOpen() {
      owner.terminals.add(this)
      this.screen = mountTerminal(this.contentEl, (message) =>
        this.session?.send(message),
      )
      try {
        this.session = startSession(
          binding,
          this.app.vault.adapter.getBasePath(),
          (message) => {
            if (message.type === 'ready') {
              this.shellPid = message.pid
              this.screen.status('Running · Bash · test vault')
              this.screen.resize()
              this.screen.focus()
            }
            if (message.type === 'snapshot') {
              this.latestSnapshot = message.snapshot
              this.screen.render(message.snapshot)
            }
            if (message.type === 'error')
              this.screen.status('Terminal error: ' + message.message)
            if (message.type === 'exit')
              this.screen.status(
                'Shell exited (' +
                  message.exitCode +
                  '). Close and reopen to start another.',
              )
            if (message.type === 'closed')
              this.screen.status(
                message.message
                  ? 'Stopped: ' + message.message
                  : 'Session closed',
              )
          },
        )
      } catch (error) {
        this.screen.status('Terminal refused: ' + error.message)
      }
    }
    async onClose() {
      owner.terminals.delete(this)
      await this.session?.close()
      this.screen?.dispose()
    }
  }
}
