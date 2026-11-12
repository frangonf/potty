import {
  cpSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  lstatSync,
  realpathSync,
  readdirSync,
  readlinkSync,
} from 'node:fs'
import { join, isAbsolute, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createFixture } from '../fixture.mjs'

export function prepareObsidian(workspace, bundle) {
  const source = realpathSync(bundle)
  const root = realpathSync(workspace)
  if (root === source || root.startsWith(source + sep))
    throw new Error('Bundle and destination overlap')
  function inspect(path) {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) {
      if (
        isAbsolute(readlinkSync(path)) ||
        !realpathSync(path).startsWith(source + sep)
      )
        throw new Error('Bundle symlink escapes its portable directory')
    } else if (stat.isDirectory()) {
      for (const name of readdirSync(path)) inspect(join(path, name))
    } else if (!stat.isFile()) throw new Error('Unsupported bundle file')
  }
  inspect(source)
  for (const name of ['runtime/node', 'probes/native.mjs']) {
    if (!lstatSync(join(source, name)).isFile())
      throw new Error('Missing portable runtime or probe')
  }
  const fixture = createFixture(workspace)
  const plugin = join(fixture.vault, '.obsidian', 'plugins', 'potty-diagnostic')
  mkdirSync(plugin, { recursive: true, mode: 0o700 })
  cpSync(source, join(plugin, 'bundle'), {
    recursive: true,
    verbatimSymlinks: true,
  })
  cpSync(
    new URL('./diagnostic.cjs', import.meta.url),
    join(plugin, 'diagnostic.cjs'),
  )
  for (const [source, destination] of [
    ['../../packages/sidecar/session.mjs', 'bundle/sidecar/session.mjs'],
    ['../../packages/sidecar/shell.mjs', 'bundle/sidecar/shell.mjs'],
    ['../../packages/sidecar/context.cjs', 'bundle/sidecar/context.cjs'],
    ['../../packages/sidecar/manager.mjs', 'bundle/sidecar/manager.mjs'],
    ['../../packages/sidecar/output.mjs', 'bundle/sidecar/output.mjs'],
    ['../../packages/protocol/wire.cjs', 'bundle/protocol/wire.cjs'],
    ['../../packages/client-core/terminal.cjs', 'terminal-client.cjs'],
    ['../../apps/obsidian/terminal-host.cjs', 'terminal-host.cjs'],
    ['../../apps/obsidian/plugin.cjs', 'plugin.cjs'],
    ['../../apps/obsidian/settings.cjs', 'settings.cjs'],
    ['../../apps/obsidian/fonts.cjs', 'fonts.cjs'],
    ['../../apps/obsidian/product-entry.cjs', 'product-entry.cjs'],
    ['../../apps/obsidian/terminal-view.cjs', 'terminal-view.cjs'],
  ]) {
    mkdirSync(join(plugin, destination, '..'), { recursive: true, mode: 0o700 })
    cpSync(new URL(source, import.meta.url), join(plugin, destination))
  }
  const binding = { ...fixture, plugin }
  const template = readFileSync(
    new URL('./plugin.cjs', import.meta.url),
    'utf8',
  )
  writeFileSync(
    join(plugin, 'main.js'),
    `const binding = ${JSON.stringify(binding)};\n${template}`,
    { flag: 'wx', mode: 0o600 },
  )
  writeFileSync(
    join(plugin, 'manifest.json'),
    JSON.stringify(
      {
        id: 'potty-diagnostic',
        name: 'Potty Diagnostic',
        version: '0.0.0',
        minAppVersion: '1.15.0',
        description: 'Development-only PTY/Ghostty host-launch diagnostic.',
        author: 'Fran',
        isDesktopOnly: true,
      },
      null,
      2,
    ) + '\n',
    { flag: 'wx', mode: 0o600 },
  )
  return binding
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    if (process.argv.length !== 3)
      throw new Error(
        'Usage: node testbench/obsidian/prepare.mjs <trusted-portable-bundle>',
      )
    console.log(
      JSON.stringify(
        prepareObsidian(
          fileURLToPath(new URL('../..', import.meta.url)),
          process.argv[2],
        ),
        null,
        2,
      ),
    )
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
