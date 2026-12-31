import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import {
  mkdtempSync,
  mkdirSync,
  chmodSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  symlinkSync,
  realpathSync,
  lstatSync,
  readdirSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { packageObsidian } from '../apps/obsidian/package.mjs'
import { PLUGIN_FILES } from '../apps/obsidian/layout.mjs'
const require = createRequire(import.meta.url)

const { dependencies } = require('../packages/sidecar/package.json')

function bundle(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'potty-package-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'bundle')
  for (const dir of [
    'runtime',
    'probes',
    'node_modules/.pnpm/pty/node_modules/@lydell/node-pty',
    'node_modules/@lydell',
    'node_modules/.pnpm/pty/node_modules/@lydell/node-pty-' +
      process.platform +
      '-' +
      process.arch,
    'node_modules/@gkoreli/ghostty-vt-js',
    'node_modules/fflate',
    'node_modules/@synthetic/unlisted',
  ])
    mkdirSync(join(source, dir), { recursive: true })
  writeFileSync(join(source, 'runtime/node'), 'synthetic runtime', {
    mode: 0o755,
  })
  writeFileSync(join(source, 'runtime/LICENSE'), 'Node license')
  writeFileSync(join(source, 'probes/runtime.mjs'), 'probe')
  writeFileSync(
    join(
      source,
      'node_modules/.pnpm/pty/node_modules/@lydell/node-pty/package.json',
    ),
    JSON.stringify({
      name: '@lydell/node-pty',
      version: dependencies['@lydell/node-pty'],
    }),
  )
  const platform = '@lydell/node-pty-' + process.platform + '-' + process.arch
  writeFileSync(
    join(
      source,
      'node_modules/.pnpm/pty/node_modules',
      platform,
      'package.json',
    ),
    JSON.stringify({
      name: platform,
      version: dependencies['@lydell/node-pty'],
    }),
  )
  writeFileSync(
    join(source, 'node_modules/@gkoreli/ghostty-vt-js/package.json'),
    JSON.stringify({
      name: '@gkoreli/ghostty-vt-js',
      version: dependencies['@gkoreli/ghostty-vt-js'],
    }),
  )
  writeFileSync(
    join(source, 'node_modules/fflate/package.json'),
    JSON.stringify({ name: 'fflate', version: dependencies.fflate }),
  )
  symlinkSync(
    '../.pnpm/pty/node_modules/@lydell/node-pty',
    join(source, 'node_modules/@lydell/node-pty'),
  )
  writeFileSync(
    join(source, 'node_modules/@synthetic/unlisted/package.json'),
    '{}',
  )
  return { root, source }
}

test('packages a standalone potty plugin with checksums and no test probes', (t) => {
  const b = bundle(t)
  // The caller's umask can narrow the fixture's requested 0755 mode.
  const sourceMode = lstatSync(join(b.source, 'runtime/node')).mode & 0o777
  const output = join(b.root, 'release')
  const result = packageObsidian(b.source, output, { version: '0.1.0-test' })
  const plugin = join(output, 'potty')
  assert.equal(result.plugin, join(realpathSync(b.root), 'release/potty'))
  const manifest = JSON.parse(
    readFileSync(join(plugin, 'manifest.json'), 'utf8'),
  )
  assert.equal(manifest.id, 'potty')
  assert.equal(manifest.name, 'Potty Terminal')
  assert.equal(manifest.version, '0.1.0-test')
  assert.equal(manifest.isDesktopOnly, true)
  for (const [, destination] of PLUGIN_FILES) {
    assert.ok(destination)
    assert.ok(existsSync(join(plugin, destination)), destination)
  }
  assert.equal(
    readFileSync(join(plugin, 'main.js'), 'utf8'),
    readFileSync(
      new URL(
        '../dist/runtime/apps/obsidian/product-entry.cjs',
        import.meta.url,
      ),
      'utf8',
    ),
  )
  const runtimeMode =
    lstatSync(join(plugin, 'bundle/runtime/node')).mode & 0o777
  assert.ok(runtimeMode & 0o100)
  assert.equal(runtimeMode, sourceMode)
  assert.equal(
    readFileSync(join(plugin, 'bundle/runtime/LICENSE'), 'utf8'),
    'Node license',
  )
  assert.equal(
    lstatSync(
      join(plugin, 'bundle/node_modules/@lydell/node-pty'),
    ).isSymbolicLink(),
    false,
  )
  assert.ok(
    existsSync(
      join(plugin, 'bundle/node_modules/@lydell/node-pty/package.json'),
    ),
  )
  for (const name of ['@synthetic', '@potty', '.pnpm'])
    assert.equal(existsSync(join(plugin, 'bundle/node_modules', name)), false)
  assert.equal(existsSync(join(plugin, 'bundle/probes')), false)
  assert.equal(existsSync(join(plugin, 'diagnostic.cjs')), false)
  assert.equal(existsSync(join(plugin, 'product-entry.cjs')), false)
  assert.ok(
    readFileSync(join(output, 'INSTALL.md'), 'utf8').includes(
      '.obsidian/plugins/potty',
    ),
  )
  assert.match(readFileSync(join(plugin, 'LICENSE'), 'utf8'), /^MIT License/)
  // Every listed checksum matches its file, and every plugin file is listed.
  const lines = readFileSync(join(output, 'SHA256SUMS'), 'utf8')
    .trim()
    .split('\n')
  assert.equal(lines.length, result.files)
  const packagedFiles = readdirSync(plugin, {
    recursive: true,
    encoding: 'utf8',
  })
    // Recursive readdir can include a symlinked directory's children. Count
    // physical files, not additional aliases through those directory links.
    .filter(
      (path) =>
        lstatSync(join(plugin, path)).isFile() &&
        realpathSync(join(plugin, path)) === join(realpathSync(plugin), path),
    )
    .map((path) => 'potty/' + path)
    .sort()
  assert.deepEqual(
    lines.map((line) => line.split('  ')[1]).sort(),
    packagedFiles,
  )
  for (const line of lines) {
    const [hash, path] = line.split('  ')
    assert.ok(path)
    const actual = createHash('sha256')
      .update(readFileSync(join(output, path)))
      .digest('hex')
    assert.equal(actual, hash, path)
  }
  assert.ok(lines.some((l) => l.endsWith('  potty/main.js')))
})

test('packaging preserves an owner-only runtime', (t) => {
  const { root, source } = bundle(t)
  chmodSync(join(source, 'runtime/node'), 0o700)
  const { plugin } = packageObsidian(source, join(root, 'release'))
  assert.equal(
    lstatSync(join(plugin, 'bundle/runtime/node')).mode & 0o777,
    0o700,
  )
})

test('the packaged entry loads the way Obsidian evaluates main.js', (t) => {
  const b = bundle(t)
  const output = join(b.root, 'vault')
  packageObsidian(b.source, output)
  const obsidian = { Plugin: class {} }
  const module: { exports: unknown } = { exports: {} }
  new Function(
    'module',
    'exports',
    'require',
    readFileSync(join(output, 'potty/main.js'), 'utf8'),
  )(module, module.exports, (id: string) =>
    id === 'obsidian' ? obsidian : require(id),
  )
  const app = { vault: { adapter: { getBasePath: () => output } } }
  const Plugin = module.exports as new (
    app: object,
    manifest: object,
  ) => { onload: unknown }
  const plugin = new Plugin(app, { id: 'potty', dir: 'potty' })
  assert.equal(plugin instanceof obsidian.Plugin, true)
  assert.equal(typeof plugin.onload, 'function')
})

test('packaging rejects links to files excluded from the standalone plugin', (t) => {
  const b = bundle(t)
  symlinkSync('../probes/runtime.mjs', join(b.source, 'node_modules/omitted'))
  const output = join(b.root, 'release')
  assert.throws(() => packageObsidian(b.source, output), /symlink/)
  assert.equal(existsSync(output), false)
})

test('packaging rejects links that depend on an omitted intermediate link', (t) => {
  const b = bundle(t)
  symlinkSync('../runtime/node', join(b.source, 'probes/alias'))
  symlinkSync('../probes/alias', join(b.source, 'node_modules/indirect'))
  const output = join(b.root, 'release')
  assert.throws(() => packageObsidian(b.source, output), /symlink/)
  assert.equal(existsSync(join(output, 'SHA256SUMS')), false)
})

test('packaging refuses existing output, incomplete bundles, and escaping symlinks', (t) => {
  const b = bundle(t)
  const output = join(b.root, 'release')
  mkdirSync(output)
  assert.throws(() => packageObsidian(b.source, output), /exists/)
  assert.throws(() => packageObsidian(b.source, 'relative/out'), /absolute/)
  assert.throws(
    () => packageObsidian(b.source, join(b.source, 'inside')),
    /overlap/,
  )
  rmSync(join(b.source, 'node_modules/@gkoreli'), { recursive: true })
  assert.throws(
    () => packageObsidian(b.source, join(b.root, 'r2')),
    /ghostty-vt-js/,
  )
  const c = bundle(t)
  symlinkSync('/etc/hosts', join(c.source, 'node_modules/escape'))
  assert.throws(() => packageObsidian(c.source, join(c.root, 'r3')), /symlink/)
  assert.equal(existsSync(join(c.root, 'r3')), false)
})

test('preflight rejects unusable runtimes, licenses and package roots before creating output', (t) => {
  const cases: [string, (file: string) => void][] = [
    ['runtime/node', (file) => chmodSync(file, 0o644)],
    [
      'runtime/node',
      (file) => {
        rmSync(file)
        symlinkSync('LICENSE', file)
      },
    ],
    [
      'runtime/LICENSE',
      (file) => {
        rmSync(file)
        mkdirSync(file)
      },
    ],
    [
      'node_modules/@gkoreli/ghostty-vt-js',
      (file) => {
        rmSync(file, { recursive: true })
        writeFileSync(file, 'invalid')
      },
    ],
  ]
  for (const [name, invalidate] of cases) {
    const { source, root } = bundle(t)
    invalidate(join(source, name))
    const output = join(root, 'release')
    assert.throws(() => packageObsidian(source, output), /runtime|node_modules/)
    assert.equal(existsSync(output), false)
  }
})

test('release preflight refuses a substituted engine or mismatched runtime dependency', (t) => {
  const b = bundle(t)
  const out = join(b.root, 'release')
  const substituted = {
    version: '0.1.0-test',
    wasm: join(b.source, 'runtime/node'),
  }
  assert.throws(() => packageObsidian(b.source, out, substituted), /checksum/)
  writeFileSync(
    join(b.source, 'node_modules/@gkoreli/ghostty-vt-js/package.json'),
    '{}',
  )
  assert.throws(() => packageObsidian(b.source, out), /version/)
  assert.equal(existsSync(out), false)
})

test('standalone layout installs only the runtime and platform clients with no plugin dependency', async (t) => {
  const { packagePlatform } = await import('../packaging/platform.mjs')
  const b = bundle(t)
  const output = join(b.root, 'platform')
  const { files } = packagePlatform(b.source, output, { desktop: false })
  assert.ok(files > 10)
  for (const name of [
    'bin/potty',
    'lib/runtime/node',
    'lib/apps/cli/potty.mjs',
    'lib/apps/cli/targets.mjs',
    'lib/packages/protocol/bundle.mjs',
    'lib/packages/protocol/files.mjs',
    'lib/apps/web/index.html',
    'lib/packages/sidecar/manager.mjs',
    'lib/packages/sidecar/journal.mjs',
    'lib/packages/sidecar/receipts.mjs',
    'lib/packages/client-core/terminal.cjs',
    'LICENSE',
    'SHA256SUMS',
  ])
    assert.ok(existsSync(join(output, name)), name)
  for (const name of [
    'lib/apps/obsidian',
    'lib/packages/sidecar/probes',
    'lib/node_modules/@synthetic',
    'lib/apps/desktop/dist/potty-window-test',
  ])
    assert.ok(!existsSync(join(output, name)), name)
  assert.ok(lstatSync(join(output, 'bin/potty')).mode & 0o100)
  assert.throws(
    () => packagePlatform(b.source, output, { desktop: false }),
    /exists/,
  )
})
