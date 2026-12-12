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
  'node_modules/@coder/libghostty-vt-node',
]

function inspect(source, path = source) {
  const stat = lstatSync(path)
  if (stat.isSymbolicLink()) {
    const destination = realpathSync(path)
    if (
      isAbsolute(readlinkSync(path)) ||
      !['runtime', 'node_modules'].some((name) => {
        const root = join(source, name)
        return destination === root || destination.startsWith(root + sep)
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
  for (const name of ['runtime', 'node_modules'])
    cpSync(join(source, name), join(plugin, 'bundle', name), {
      recursive: true,
      verbatimSymlinks: true,
    })
  if (bytes) {
    mkdirSync(join(plugin, 'bundle/sidecar'))
    writeFileSync(join(plugin, 'bundle/sidecar/ghostty-vt.wasm'), bytes)
  }
  // A link can resolve in the source through a directory that is not copied.
  try {
    inspect(join(plugin, 'bundle'))
  } catch (error) {
    throw new Error('Bundle symlink is invalid after packaging', {
      cause: error,
    })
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
          'Prototype local terminal with a Ghostty-based engine. Not a finished product.',
        author: 'Fran',
        isDesktopOnly: true,
      },
      null,
      2,
    ) + '\n',
  )
  writeFileSync(
    join(target, 'INSTALL.md'),
    `# Potty Terminal ${version} (prototype)

The native stack has been tested only on macOS arm64 with Obsidian 1.15.0.
This package still needs live installation and visual acceptance. Not a finished product.
Use a synthetic test vault, not your real notes.

1. Verify the files with \`shasum -a 256 -c SHA256SUMS\` from this folder.
2. Copy the entire \`potty\` folder to \`<synthetic-vault>/.obsidian/plugins/potty\`.
   Preserve relative symlinks and executable permissions. Do not copy only main.js.
   If replacing an installed version, disable only that test-vault plugin first;
   its existing shells will end. Keep a backup outside the plugins directory.
3. In Obsidian: Settings → Community plugins → reload the list, then enable **Potty Terminal**.
4. Select **Clean environment** in Potty Terminal settings before opening a terminal
   if you do not want your normal startup files loaded.
5. Run **Potty Terminal: Open Potty terminal** from the command palette.

The default **User shell** loads your normal shell startup files and can save history.
State is kept in \`$XDG_STATE_HOME/potty\` or \`~/.local/state/potty\`, outside the vault.
Neither shell mode is a filesystem sandbox. Both have your account's permissions.

Closing a pane detaches; reopening it should attach to the same shell.
Run \`exit\` to end that shell. Disabling the plugin stops its manager and sessions.
App-restart persistence is not implemented. Do not use valuable long-running jobs.
Scrollback, selection/copy, paste, mouse reporting, terminal replies, and mode-aware
input remain incomplete. Full-screen apps and coding agents are not accepted yet.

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
