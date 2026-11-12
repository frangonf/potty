// prepare.mjs embeds this development fixture's binding above this source.
// Obsidian's reload re-runs main.js, but cached modules would keep the old code.
// Obsidian's plugin require has no .cache, so use Node's shared module cache.
const cache = require.cache || require('module')._cache
for (const key of Object.keys(cache))
  if (key.startsWith(binding.plugin + '/') && !key.includes('/node_modules/'))
    delete cache[key]
module.exports = require(binding.plugin + '/plugin.cjs')(require('obsidian'), {
  binding,
  guarded: true,
})
