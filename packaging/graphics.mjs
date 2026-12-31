// Bundle fixed, offline Linux applications. Keep the notices next to
// the private build and serve only runtime assets on loopback.
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { hash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  readdirSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { sourceNotice } from './sources.mjs'
import { buildDiskPlan } from './review-disk.mjs'
import { installPalette } from './graphics-gtk.mjs'
import profile from '../examples/graphics/qt-profile.json' with { type: 'json' }

const { values } = parseArgs({
  options: {
    qt: { type: 'boolean' },
    widgets: { type: 'boolean' },
    gtk: { type: 'boolean' },
    out: { type: 'string' },
  },
})
const guest =
  (values.widgets
    ? process.env.POTTY_GRAPHICS_WIDGETS
    : values.qt
      ? process.env.POTTY_GRAPHICS_QT
      : process.env.POTTY_GRAPHICS) ||
  execFileSync(
    'nix-build',
    [
      '--no-out-link',
      'nix/graphics.nix',
      ...(values.widgets
        ? ['--arg', 'widgets', 'true']
        : values.qt
          ? ['--arg', 'qt', 'true']
          : []),
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
  ).trim()
if ((values.widgets || values.qt) && !existsSync(join(guest, 'qt.erofs')))
  throw Error('Missing Qt guest image')
const sdk = JSON.parse(readFileSync('packages/session/package.json', 'utf8'))
  .publishConfig.exports['./experimental/graphics']
const out = values.out ?? 'dist/graphics'
if (values.out !== undefined && (!out || existsSync(out)))
  throw Error('Choose a new graphics directory')
const kernel = 'node_modules/unkernel'
const studio = readFileSync(join(guest, 'studio'))
const editor = values.widgets ? readFileSync(join(guest, 'editor')) : undefined
if (
  editor &&
  (editor.length > 4 * 1024 * 1024 || editor.readUInt16LE(18) !== 183)
)
  throw Error('Expected the ARM64 editor executable')
if (studio.length > 4 * 1024 * 1024 || studio.readUInt16LE(18) !== 183)
  throw Error('Expected the ARM64 studio executable')
mkdirSync(out, { recursive: true })
writeFileSync(join(out, 'studio'), studio)
if (editor) writeFileSync(join(out, 'editor'), editor)
else rmSync(join(out, 'editor'), { force: true })
copyFileSync(join(kernel, 'dist/unkernel.wasm'), join(out, 'unkernel.wasm'))
for (const name of ['index.html', 'graphics.css'])
  copyFileSync(join('examples/graphics', name), join(out, name))
const notices = join(out, 'notices')
mkdirSync(notices, { recursive: true })
for (const name of readdirSync(join(guest, 'notices')))
  writeFileSync(join(notices, name), readFileSync(join(guest, 'notices', name)))
for (const name of ['LICENSE', 'LICENSE-MIT', 'THIRD-PARTY.md'])
  copyFileSync(join(kernel, name), join(notices, 'unkernel-' + name))
copyFileSync(
  'node_modules/@noble/hashes/LICENSE',
  join(notices, 'hashes-LICENSE'),
)
copyFileSync('LICENSE', join(notices, 'LICENSE'))
writeFileSync(join(notices, 'SOURCES.txt'), sourceNotice())
function onDemand(image, url) {
  const block = 128 * 1024
  const parts = []
  for (let start = 0; start < image.length; start += block)
    parts.push([start, Math.min(block, image.length - start)])
  const disk = buildDiskPlan(image, url, parts)
  disk.prefetch = []
  return disk
}
const gtk = installPalette(out, values.gtk, onDemand)
const qt = join(guest, 'qt.erofs')
const app = 'Calculator.qml'
let disk = null
let qmlDigest = null
if (existsSync(qt)) {
  const qml = readFileSync(join('examples/graphics', app))
  qmlDigest = hash('sha256', qml)
  const image = readFileSync(qt)
  // The Qt loader touches short scattered regions in a large Nix closure.
  // Only prefetch the profile for the exact disk used in the offline test.
  if (profile.sha256 === hash('sha256', image)) {
    disk = buildDiskPlan(image, '/qt.erofs', profile.ranges)
  } else {
    disk = onDemand(image, '/qt.erofs')
  }
  writeFileSync(join(out, 'qt.erofs'), image)
  writeFileSync(
    join(notices, 'qt-closure.txt'),
    readFileSync(join(guest, 'qt-closure.txt')),
  )
  writeFileSync(join(out, app), qml)
} else {
  // Rebuilding the compact demo must also remove optional assets from it.
  for (const file of ['qt.erofs', app, 'notices/qt-closure.txt'])
    rmSync(join(out, file), { force: true })
}
copyFileSync(join('packages/session', sdk.import), join(out, 'framebuffer.mjs'))
await build({
  entryPoints: ['examples/graphics/graphics.ts', 'examples/graphics/worker.ts'],
  plugins: [
    {
      name: 'graphics-sdk',
      setup(build) {
        build.onResolve(
          { filter: /^@potty\/session\/experimental\/graphics$/ },
          () => ({ path: './framebuffer.mjs', external: true }),
        )
      },
    },
  ],
  outdir: out,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  format: 'esm',
  define: {
    STUDIO_SHA256: JSON.stringify(hash('sha256', studio)),
    HAS_QT: JSON.stringify(!!disk),
    HAS_EDITOR: JSON.stringify(!!editor),
    HAS_GTK: JSON.stringify(!!gtk),
    GTK_DISK: JSON.stringify(gtk),
    EDITOR_SHA256: JSON.stringify(editor ? hash('sha256', editor) : null),
    QT_DISK: JSON.stringify(disk),
    CALCULATOR_SHA256: JSON.stringify(qmlDigest),
  },
})
