// Source prototype adapter. Packaging and live acceptance are separate steps.
/** @import { Api, App, ManagerOptions, Manifest, PluginBinding, PluginOptions, PottyPlugin as Owner, Settings, TerminalView as Pane, TerminalViewClass } from './src/types.ts' */

/**
 * @param {Api} api
 * @param {PluginOptions} [options]
 * @returns {new (app: App, manifest: Manifest) => Owner}
 */
module.exports = function createPlugin(
  api,
  {
    binding: providedBinding,
    guarded = false,
    environment,
    stateRoot,
    listFonts,
  } = {},
) {
  const { Plugin, Notice, ItemView } = api
  return class PottyPlugin extends Plugin {
    // onload sets these two before anything reads them.
    binding = /** @type {PluginBinding} */ (/** @type {unknown} */ (undefined))
    /** @type {ManagerOptions} */
    managerOptions = {}
    viewType = ''
    unloading = false
    /** @type {Set<Pane>} */
    terminals = new Set()
    /** @type {Owner['controller']} */
    controller
    /** @type {Owner['manager']} */
    manager
    settings = /** @type {Settings} */ (/** @type {unknown} */ (undefined))
    /** @type {Promise<void>} */
    fontsReady = Promise.resolve()
    async onload() {
      /** @type {PluginBinding} */
      let binding
      try {
        binding = this.binding =
          providedBinding ||
          require('./terminal-host.cjs').createProductBinding(
            this,
            stateRoot ? { stateRoot } : undefined,
          )
        if (guarded) {
          const { validateVault } = require(binding.plugin + '/diagnostic.cjs')
          validateVault(binding, this.app.vault.adapter.getBasePath())
        }
        this.managerOptions = { guarded, environment }
        await require('./settings.cjs')(this, api, {
          guarded,
          listFonts,
          validateProfile: require(binding.plugin + '/bundle/protocol/wire.cjs')
            .validateProfile,
        })
      } catch (error) {
        new Notice('Potty diagnostic refused this vault: ' + error.message)
        return
      }
      // Distinct views let the guarded diagnostic and the normal plugin share a vault.
      this.viewType = guarded ? 'potty-test-terminal' : 'potty-terminal'
      this.unloading = false
      this.terminals = new Set()
      /** @type {TerminalViewClass} */
      const TerminalView = require(binding.plugin + '/terminal-view.cjs')(
        binding,
        this,
        ItemView,
      )
      this.registerView(this.viewType, (leaf) => new TerminalView(leaf))
      if (!guarded) require('./workspace.cjs').install(this, api, TerminalView)
      this.addCommand({
        id: 'open-terminal',
        name: 'Open Potty terminal',
        callback: async () => {
          try {
            if (guarded)
              require(binding.plugin + '/diagnostic.cjs').validateVault(
                binding,
                this.app.vault.adapter.getBasePath(),
              )
            const existing = this.app.workspace.getLeavesOfType(
              this.viewType,
            )[0]
            const leaf = existing || this.app.workspace.getLeaf('tab')
            if (!existing)
              await leaf.setViewState({
                type: this.viewType,
                active: true,
              })
            await this.app.workspace.revealLeaf(leaf)
            leaf.view.screen?.focus()
          } catch (error) {
            new Notice('Potty terminal refused: ' + error.message)
          }
        },
      })
      if (guarded)
        this.addCommand({
          id: 'run-diagnostic',
          name: 'Run Potty diagnostic',
          callback: async () => {
            if (this.controller) {
              new Notice('Potty diagnostic is already running')
              return
            }
            this.controller = new AbortController()
            try {
              const { runDiagnostic } = require(
                binding.plugin + '/diagnostic.cjs',
              )
              const result = await runDiagnostic(
                binding,
                this.app.vault.adapter.getBasePath(),
                this.controller.signal,
              )
              new Notice(
                'Potty diagnostic ' +
                  result.status +
                  '. Report: ' +
                  result.reportPath,
                15000,
              )
            } catch (error) {
              new Notice(
                'Potty diagnostic refused or failed: ' + error.message,
                15000,
              )
            } finally {
              this.controller = null
            }
          },
        })
    }
    onunload() {
      this.unloading = true
      this.controller?.abort()
      for (const view of this.terminals || []) {
        view.closed = true
        void view.session?.detach()
        view.screen?.dispose()
      }
      void this.manager?.close()
    }
  }
}
