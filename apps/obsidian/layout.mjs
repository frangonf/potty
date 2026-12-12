// Source files of the Obsidian plugin and their place inside the plugin folder.
// The test-vault preparer and the release packager both use this list.
export const PLUGIN_FILES = [
  ['packages/sidecar/journal.mjs', 'bundle/sidecar/journal.mjs'],
  ['packages/sidecar/host.cjs', 'bundle/sidecar/host.cjs'],
  ['apps/obsidian/workspace.cjs', 'workspace.cjs'],
  ['packages/sidecar/vt.mjs', 'bundle/sidecar/vt.mjs'],
  ['packages/sidecar/session.mjs', 'bundle/sidecar/session.mjs'],
  ['packages/sidecar/worker.mjs', 'bundle/sidecar/worker.mjs'],
  ['packages/sidecar/shell.mjs', 'bundle/sidecar/shell.mjs'],
  ['packages/sidecar/context.cjs', 'bundle/sidecar/context.cjs'],
  ['packages/sidecar/manager.mjs', 'bundle/sidecar/manager.mjs'],
  ['packages/sidecar/output.mjs', 'bundle/sidecar/output.mjs'],
  ['packages/protocol/wire.cjs', 'bundle/protocol/wire.cjs'],
  ['packages/client-core/terminal.cjs', 'terminal-client.cjs'],
  ['apps/obsidian/terminal-host.cjs', 'terminal-host.cjs'],
  ['apps/obsidian/plugin.cjs', 'plugin.cjs'],
  ['apps/obsidian/settings.cjs', 'settings.cjs'],
  ['apps/obsidian/fonts.cjs', 'fonts.cjs'],
  ['apps/obsidian/terminal-view.cjs', 'terminal-view.cjs'],
]
