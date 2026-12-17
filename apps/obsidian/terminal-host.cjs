const { join, sep, isAbsolute } = require('node:path')
const { realpathSync, existsSync } = require('node:fs')
/** @import { ManagerOptions, PluginBase, PluginBinding } from './src/types.ts' */
/** @import { Manager } from '../../packages/sidecar/src/types.ts' */
const source = join(__dirname, 'bundle/sidecar/host.cjs')
/** @type {typeof import('../../packages/sidecar/host.cjs')} */
const { defaultStateRoot, projectBinding } = require(
  existsSync(source) ? source : '../../packages/sidecar/host.cjs',
)

/**
 * @param {Pick<PluginBase, 'app' | 'manifest'>} owner
 * @param {{ stateRoot?: string }} [options]
 * @returns {PluginBinding}
 */
function createProductBinding(owner, { stateRoot = defaultStateRoot() } = {}) {
  const vault = realpathSync(owner.app.vault.adapter.getBasePath())
  const dir = owner.manifest.dir
  if (typeof dir !== 'string' || isAbsolute(dir))
    throw new Error('Invalid plugin directory')
  const plugin = join(vault, dir)
  if (
    plugin === vault ||
    !plugin.startsWith(vault + sep) ||
    realpathSync(plugin) !== plugin
  )
    throw new Error('Unsafe plugin directory')
  const { directory, runId } = projectBinding(vault, {
    stateRoot,
    scope: plugin,
  })
  return { vault, plugin, directory, runId }
}

/**
 * @param {PluginBinding} binding
 * @param {string} actualVault
 * @param {ManagerOptions} [options]
 * @returns {Manager | undefined}
 */
function createSessionManager(binding, actualVault, options = {}) {
  const guarded = options.guarded ?? true
  function validate() {
    if (guarded)
      require(binding.plugin + '/diagnostic.cjs').validateVault(
        binding,
        actualVault,
      )
    else if (actualVault !== binding.vault) throw new Error('Wrong vault')
  }
  validate()
  const host = join(binding.plugin, 'bundle/sidecar/host.cjs')
  if (realpathSync(host) !== host) throw new Error('Unsafe terminal path')
  return require(host).connectProject(
    { ...binding, root: actualVault },
    {
      ...options,
      guarded,
      validateHost: validate,
      executable: join(binding.plugin, 'bundle/runtime/node'),
    },
  )
}
module.exports = {
  createSessionManager,
  createProductBinding,
  defaultStateRoot,
}
