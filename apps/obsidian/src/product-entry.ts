// Prototype entry for normal deployment. The diagnostic does not load this file.
// Obsidian evaluates main.js without a file path, so relative requires cannot resolve.
// The constructor finds this plugin's folder from its manifest and returns the real plugin.
import type { App, Manifest } from './types.ts'

const obsidian: typeof import('obsidian') = require('obsidian')
const { join, isAbsolute, sep }: typeof import('path') = require('path')
const { realpathSync }: typeof import('fs') = require('fs')

export default class PottyEntry extends obsidian.Plugin {
  constructor(app: App, manifest: Manifest) {
    super(app, manifest)
    const vault = realpathSync(app.vault.adapter.getBasePath())
    const dir = manifest.dir
    if (typeof dir !== 'string' || isAbsolute(dir))
      throw new Error('Invalid plugin directory')
    const plugin = realpathSync(join(vault, dir))
    if (!plugin.startsWith(vault + sep))
      throw new Error('Unsafe plugin directory')
    // Obsidian's reload re-runs main.js, but cached modules would keep the old code.
    // Obsidian's plugin require has no .cache, so use Node's shared module cache.
    const cache = require.cache || (require('module') as any)._cache
    for (const key of Object.keys(cache))
      if (
        key.startsWith(plugin + sep) &&
        !key.includes(sep + 'node_modules' + sep)
      )
        delete cache[key]
    const PottyPlugin = require(join(plugin, 'plugin.cjs'))(obsidian)
    return new PottyPlugin(app, manifest)
  }
}
