import { coreFiles } from '../../packaging/layout.mjs'
export const PLUGIN_FILES = [
  ...coreFiles.map((file) => [
    file,
    file.startsWith('packages/client-core/')
      ? 'terminal-client.cjs'
      : file.replace('packages/', 'bundle/'),
  ]),
  ['apps/obsidian/workspace.cjs', 'workspace.cjs'],
  ['apps/obsidian/pane-modal.cjs', 'pane-modal.cjs'],
  ['apps/obsidian/terminal-host.cjs', 'terminal-host.cjs'],
  ['apps/obsidian/plugin.cjs', 'plugin.cjs'],
  ['apps/obsidian/settings.cjs', 'settings.cjs'],
  ['apps/obsidian/fonts.cjs', 'fonts.cjs'],
  ['apps/obsidian/terminal-view.cjs', 'terminal-view.cjs'],
]
