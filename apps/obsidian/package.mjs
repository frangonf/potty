// Maintainer packaging: builds a standalone, offline `potty` plugin folder from a
// trusted portable bundle (official Node runtime plus the sidecar's production
// dependencies, as in docs/portable-runtime.md). It downloads nothing.
// Usage: node apps/obsidian/package.mjs <trusted-portable-bundle> <new-output-dir>
import {
  accessSync,
  constants,
  statSync,
  cpSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  lstatSync,
  realpathSync,
  readdirSync,
  readlinkSync,
  existsSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { join, isAbsolute, sep, relative, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { PLUGIN_FILES } from './layout.mjs'

const repo = fileURLToPath(new URL('../..', import.meta.url))
const REQUIRED = [
  'runtime/node',
  'runtime/LICENSE',
  'node_modules/@lydell/node-pty',
  'node_modules/@gkoreli/ghostty-vt-js',
]

function inspect(source, path = source) {
  const stat = lstatSync(path)
  if (stat.isSymbolicLink()) {
    const destination = realpathSync(path)
    if (
      isAbsolute(readlinkSync(path)) ||
      !['runtime', 'node_modules'].some((name) => {
        const root = join(source, name)
        const immediate = join(dirname(path), readlinkSync(path))
        return (
          (immediate === root || immediate.startsWith(root + sep)) &&
          (destination === root || destination.startsWith(root + sep))
        )
      })
    )
      throw new Error(
        'Bundle symlink escapes the packaged directories: ' + path,
      )
  } else if (stat.isDirectory()) {
    for (const name of readdirSync(path)) inspect(source, join(path, name))
  } else if (!stat.isFile()) throw new Error('Unsupported bundle file: ' + path)
}

function regularFiles(root, path = root) {
  const stat = lstatSync(path)
  if (stat.isSymbolicLink()) return []
  if (stat.isDirectory())
    return readdirSync(path)
      .sort()
      .flatMap((name) => regularFiles(root, join(path, name)))
  return [relative(root, path)]
}

export function packageObsidian(
  bundle,
  output,
  { version = '0.0.0', wasm } = {},
) {
  if (typeof output !== 'string' || !isAbsolute(output))
    throw new Error('Output must be an absolute path')
  const source = realpathSync(bundle)
  const parent = realpathSync(dirname(output))
  const target = join(parent, relative(dirname(output), output))
  if (
    target === source ||
    target.startsWith(source + sep) ||
    source.startsWith(target + sep)
  )
    throw new Error('Bundle and output overlap')
  if (existsSync(target)) throw new Error('Output already exists: ' + target)
  inspect(source)
  for (const name of REQUIRED) {
    const file = join(source, name)
    if (!existsSync(file)) throw new Error('Bundle is missing ' + name)
    if (name.startsWith('runtime/')) {
      // The host refuses any symlink along the runtime path.
      if (realpathSync(file) !== file || !lstatSync(file).isFile())
        throw new Error('Expected a regular file at ' + name)
      accessSync(
        file,
        name === 'runtime/node' ? constants.X_OK : constants.R_OK,
      )
    } else if (!statSync(file).isDirectory()) {
      throw new Error('Expected a dependency directory at ' + name)
    }
  }

  const dependencies = JSON.parse(
    readFileSync(join(repo, 'packages/sidecar/package.json'), 'utf8'),
  ).dependencies
  const pty = '@lydell/node-pty'
  const native = pty + '-' + process.platform + '-' + process.arch
  const wrapper = '@gkoreli/ghostty-vt-js'
  const modules = join(source, 'node_modules')
  const sources = [
    [pty, realpathSync(join(modules, pty))],
    [wrapper, realpathSync(join(modules, wrapper))],
  ]
  sources.push([
    native,
    realpathSync(sources[0][1] + '-' + process.platform + '-' + process.arch),
  ])
  for (const [name, dir] of sources) {
    const info = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
    if (
      info.name !== name ||
      info.version !== dependencies[name === native ? pty : name]
    )
      throw new Error('Unexpected package version for ' + name)
  }
  const bytes = wasm && readFileSync(wasm)
  if (
    bytes &&
    createHash('sha256').update(bytes).digest('hex') !==
      '88a0576be140e0e2202b8308973f72dc4a218a0802f3223593fadcb816a2101b'
  )
    throw new Error('Unexpected WASM checksum')
  mkdirSync(target, { mode: 0o755 })
  const plugin = join(target, 'potty')
  mkdirSync(join(plugin, 'bundle'), { recursive: true, mode: 0o755 })
  // The trusted deploy also contains probe-only dependencies and pnpm's
  // machine-specific paths. Copy only the exact, self-contained runtime packages.
  mkdirSync(join(plugin, 'bundle/runtime'))
  for (const name of ['runtime/node', 'runtime/LICENSE'])
    cpSync(join(source, name), join(plugin, 'bundle', name))
  for (const [name, dir] of sources) {
    const dest = join(plugin, 'bundle/node_modules', name)
    mkdirSync(dirname(dest), { recursive: true })
    cpSync(dir, dest, {
      recursive: true,
      filter: (file) => {
        if (lstatSync(file).isSymbolicLink())
          throw new Error('Unexpected nested dependency symlink')
        return true
      },
    })
  }
  if (bytes) {
    mkdirSync(join(plugin, 'bundle/sidecar'))
    writeFileSync(join(plugin, 'bundle/sidecar/ghostty-vt.wasm'), bytes)
  }
  for (const [from, to] of PLUGIN_FILES) {
    mkdirSync(join(plugin, to, '..'), { recursive: true })
    cpSync(join(repo, from), join(plugin, to))
  }
  cpSync(join(repo, 'apps/obsidian/product-entry.cjs'), join(plugin, 'main.js'))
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
This is a private test package, not a licensed public release.
No runtime downloads, dependency installation, or compilation are needed at test time.
`,
  )
  const files = regularFiles(target, plugin)
  const sums = files.map(
    (file) =>
      createHash('sha256')
        .update(readFileSync(join(target, file)))
        .digest('hex') +
      '  ' +
      file,
  )
  writeFileSync(join(target, 'SHA256SUMS'), sums.join('\n') + '\n')
  return { plugin, files: files.length, checksums: join(target, 'SHA256SUMS') }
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
