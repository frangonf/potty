// Assemble only the pinned runtime closure from a trusted platform deploy.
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
import { fileURLToPath } from 'node:url'

export const repo = fileURLToPath(new URL('..', import.meta.url))
export const runtime = join(repo, 'dist/runtime')
const REQUIRED = [
  'runtime/node',
  'runtime/LICENSE',
  'node_modules/@lydell/node-pty',
  'node_modules/@gkoreli/ghostty-vt-js',
  'node_modules/fflate',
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

export function prepare(bundle, output, { plugin = false, wasm } = {}) {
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
    ['fflate', realpathSync(join(modules, 'fflate'))],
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
  const dest = join(target, plugin ? 'potty/bundle' : 'lib')
  mkdirSync(dest, { recursive: true })
  // The trusted deploy also contains probe-only dependencies and pnpm's
  // machine-specific paths. Copy only the exact, self-contained runtime packages.
  mkdirSync(join(dest, 'runtime'))
  for (const name of ['runtime/node', 'runtime/LICENSE'])
    cpSync(join(source, name), join(dest, name))
  for (const [name, dir] of sources) {
    const dest = join(
      target,
      plugin ? 'potty/bundle' : 'lib',
      'node_modules',
      name,
    )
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
    const dir = join(dest, plugin ? 'sidecar' : 'packages/sidecar')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'ghostty-vt.wasm'), bytes)
  }

  return target
}
export function checksums(target, path = target) {
  const files = regularFiles(target, path)
  const sums = files.map(
    (file) =>
      createHash('sha256')
        .update(readFileSync(join(target, file)))
        .digest('hex') +
      '  ' +
      file,
  )
  writeFileSync(join(target, 'SHA256SUMS'), sums.join('\n') + '\n')
  return { files: files.length, checksums: join(target, 'SHA256SUMS') }
}
