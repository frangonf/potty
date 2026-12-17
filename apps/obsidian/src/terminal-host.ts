const {
  join,
  sep,
  isAbsolute,
}: typeof import('node:path') = require('node:path')
const {
  realpathSync,
  existsSync,
}: typeof import('node:fs') = require('node:fs')
import type { ManagerOptions, PluginBase, PluginBinding } from './types.ts'
import type { Manager } from '../../../packages/sidecar/src/types.ts'

const source = join(__dirname, 'bundle/sidecar/host.cjs')

const {
  defaultStateRoot,
  projectBinding,
}: typeof import('../../../packages/sidecar/src/host.ts').default = require(
  existsSync(source) ? source : '../../packages/sidecar/host.cjs',
)

function createProductBinding(
  owner: Pick<PluginBase, 'app' | 'manifest'>,
  { stateRoot = defaultStateRoot() }: { stateRoot?: string } = {},
): PluginBinding {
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

function createSessionManager(
  binding: PluginBinding,
  actualVault: string,
  options: ManagerOptions = {},
): Manager | undefined {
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
export default {
  createSessionManager,
  createProductBinding,
  defaultStateRoot,
}
