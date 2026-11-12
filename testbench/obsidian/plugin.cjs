// prepare.mjs embeds this development fixture's binding above this source.
module.exports = require(binding.plugin + '/plugin.cjs')(require('obsidian'), {
  binding,
  guarded: true,
})
