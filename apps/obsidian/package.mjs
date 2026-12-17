// Maintainer packaging: builds a standalone, offline `potty` plugin folder from a
// trusted portable bundle (official Node runtime plus the sidecar's production
// dependencies, as in docs/portable-runtime.md). It downloads nothing.
// Usage: node apps/obsidian/package.mjs <trusted-portable-bundle> <new-output-dir>
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { prepare, checksums, repo, runtime } from '../../packaging/portable.mjs'
import { PLUGIN_FILES } from './layout.mjs'

export function packageObsidian(
  bundle,
  output,
  { version = '0.0.0', wasm } = {},
) {
  const target = prepare(bundle, output, { plugin: true, wasm })
  const plugin = join(target, 'potty')
  mkdirSync(plugin, { recursive: true })
  cpSync(join(repo, 'LICENSE'), join(plugin, 'LICENSE'))
  for (const [from, to] of PLUGIN_FILES) {
    mkdirSync(join(plugin, to, '..'), { recursive: true })
    cpSync(join(runtime, from), join(plugin, to))
  }
  cpSync(
    join(runtime, 'apps/obsidian/product-entry.cjs'),
    join(plugin, 'main.js'),
  )
  writeFileSync(
    join(plugin, 'manifest.json'),
    JSON.stringify(
      {
        id: 'potty',
        name: 'Potty Terminal',
        version,
        minAppVersion: '1.15.0',
        description:
          'Local terminal tabs with a Ghostty engine and detachable shell sessions. Private evaluation build.',
        author: 'Fran',
        isDesktopOnly: true,
      },
      null,
      2,
    ) + '\n',
  )
  writeFileSync(
    join(target, 'INSTALL.md'),
    `# Potty Terminal ${version} (private candidate)

Built for ${process.platform} ${process.arch}. Desktop acceptance is pending.
Use only the approved synthetic vault. The previous macOS arm64 diagnostic ran on Obsidian 1.15.0.

1. Verify the archive checksum before extraction and run \`shasum -a 256 -c SHA256SUMS\` from this folder.
2. Before replacing a build, exit all test shells and stop the sidecar with the matching plugin. Disable that plugin and back up the old folder outside the plugins directory.
3. Copy the complete \`potty\` folder into \`<synthetic-vault>/.obsidian/plugins/potty\`, preserving executable permissions.
4. Reload the community plugin list and enable Potty Terminal. Select **Clean environment** before opening a shell for synthetic tests. Leave session lifetime on **foreground**.
5. Run **Open Potty terminal**. Try a second tab, Shift-drag to select and the copy command. Closing a pane detaches. Use **Switch terminal session** to return or **Stop sidecar** to end all shells.

The default user shell loads startup files and may save history. Both modes have your account permissions.
State lives under \`$XDG_STATE_HOME/potty\` or \`~/.local/state/potty\`. The experimental persistent option keeps the launch environment and shells alive after quitting. Only test it on an isolated guest or test machine.
Do not use valuable long-running jobs. Manual compatibility and redistribution review remain open.

Node's complete LICENSE is in \`potty/bundle/runtime/LICENSE\`.
Dependency license files remain in \`potty/bundle/node_modules\`.
Potty is MIT licensed, see \`LICENSE\`. This is a test package, not a supported release.
No runtime downloads, dependency installation, or compilation are needed at test time.
`,
  )
  return { plugin, ...checksums(target, plugin) }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    if (![4, 5].includes(process.argv.length))
      throw new Error(
        'Usage: node apps/obsidian/package.mjs <trusted-portable-bundle> <new-output-dir> [version]',
      )
    const version =
      process.argv[4] ??
      JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version
    console.log(
      JSON.stringify(
        packageObsidian(process.argv[2], process.argv[3], {
          version,
          wasm: process.env.POTTY_VT_WASM,
        }),
        null,
        2,
      ),
    )
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
