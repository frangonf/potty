import { declarations } from './declarations.mjs'
import { build } from 'esbuild'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { repo, runtime } from './portable.mjs'
import ts from 'typescript6'
import { sourceNotice } from './sources.mjs'

for (const name of ['session', 'react']) {
  const root = join(repo, 'packages', name)
  await build({
    entryPoints: [join(runtime, 'packages', name, 'index.mjs')],
    outfile: join(root, 'dist/index.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    external: ['react'],
  })
}
// Ship the canonical protocol types without a transitive workspace dependency.
const protocol = readFileSync(
  join(repo, 'packages/protocol/src/index.ts'),
  'utf8',
)
const source = ts.createSourceFile('index.ts', protocol, ts.ScriptTarget.Latest)
writeFileSync(
  join(repo, 'packages/session/dist/protocol.d.mts'),
  source.statements
    .filter(ts.isTypeAliasDeclaration)
    .map((node) => node.getText(source))
    .join('\n') + '\n',
)

import { createRequire } from 'node:module'
import { cpSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { verifyModule } from '../dist/runtime/packages/sidecar/vt.mjs'
const sidecar = createRequire(join(repo, 'packages/sidecar/package.json'))
const pkg = join(repo, 'packages/session')
// Keep optional browser-only types self-contained for packed session consumers.
cpSync(
  join(repo, 'packages/netbird/types.d.mts'),
  join(pkg, 'dist/netbird.d.mts'),
)
const assets = join(pkg, 'dist/guest')
mkdirSync(assets, { recursive: true })
const ghost = dirname(sidecar.resolve('@gkoreli/ghostty-vt-js/package.json'))
const wasm = readFileSync(
  process.env.POTTY_VT_WASM || sidecar.resolve('@gkoreli/ghostty-vt-js/wasm'),
)
verifyModule(wasm)
writeFileSync(join(assets, 'ghostty.wasm'), wasm)
const kernel = join(repo, 'node_modules/unkernel')
cpSync(join(kernel, 'dist/unkernel.wasm'), join(assets, 'unkernel.wasm'))
for (const [prefix, root, files] of [
  ['unkernel', kernel, ['LICENSE', 'LICENSE-MIT', 'THIRD-PARTY.md']],
  ['ghostty', ghost, ['LICENSE', 'THIRD_PARTY_NOTICES.md']],
  ['hashes', join(repo, 'node_modules/@noble/hashes'), ['LICENSE']],
])
  for (const name of files)
    cpSync(join(root, name), join(assets, prefix + '-' + name))
writeFileSync(join(assets, 'SOURCES.txt'), sourceNotice())
await build({
  entryPoints: [join(runtime, 'packages/session/guest.mjs')],
  outfile: join(pkg, 'dist/guest.mjs'),
  format: 'esm',
  bundle: true,
  external: ['./index.mjs'],
})
await build({
  entryPoints: [join(runtime, 'packages/session/worker.mjs')],
  outfile: join(assets, 'worker.mjs'),
  format: 'esm',
  bundle: true,
  define: {
    VT_HASH: JSON.stringify(createHash('sha256').update(wasm).digest('hex')),
  },
  alias: {
    '@gkoreli/ghostty-vt-js/browser-terminal': join(
      ghost,
      'dist/browser-terminal/index.js',
    ),
    'potty-vt-effects': join(ghost, 'dist/browser-terminal/vt/effects.js'),
    'potty-vt-paste': join(ghost, 'dist/wasm/paste.js'),
  },
})

// Keep the browser and Node gateway entry points separate. Copy only their
// runtime dependencies, leaving the optional NetBird WASM assets in place.
for (const [name, modules] of Object.entries({
  network: ['index', 'fetch', 'server', 'usage', 'codex', 'openai'],
  netbird: [
    'index',
    'options',
    'network',
    'driver',
    'replies',
    'errors',
    'identity',
  ],
  'unkernel-netbird': ['index', 'publish'],
})) {
  const root = join(repo, 'packages', name)
  mkdirSync(join(root, 'dist'), { recursive: true })
  for (const module of modules)
    cpSync(
      join(runtime, 'packages', name, module + '.mjs'),
      join(root, 'dist', module + '.mjs'),
    )
}
declarations()
