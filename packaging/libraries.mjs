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
// The optional display owns no second copy of the session SDK.
await build({
  entryPoints: [join(runtime, 'packages/react/preview.mjs')],
  outfile: join(repo, 'packages/react/dist/preview.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  external: ['react', '@potty/session/preview'],
})
// Ship the canonical protocol types without a transitive workspace dependency.
for (const [input, output] of [
  ['index', 'protocol'],
  ['review', 'review-schema'],
]) {
  const text = readFileSync(
    join(repo, 'packages/protocol/src/' + input + '.ts'),
    'utf8',
  )
  const source = ts.createSourceFile(
    input + '.ts',
    text,
    ts.ScriptTarget.Latest,
  )
  writeFileSync(
    join(repo, 'packages/session/dist/' + output + '.d.mts'),
    source.statements
      .filter(ts.isTypeAliasDeclaration)
      .map((node) => node.getText(source))
      .join('\n') + '\n',
  )
}

import { createRequire } from 'node:module'
import { cpSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { verifyModule } from '../dist/runtime/packages/sidecar/vt.mjs'
const sidecar = createRequire(join(repo, 'packages/sidecar/package.json'))
const pkg = join(repo, 'packages/session')
// Keep the Node installer separate from both browser bundles.
for (const name of ['assets.mjs', 'assets.d.mts', 'build.d.mts'])
  cpSync(join(pkg, 'src', name), join(pkg, 'dist', name))
await build({
  entryPoints: [join(pkg, 'src/build.mjs')],
  outfile: join(pkg, 'dist/build.mjs'),
  platform: 'node',
  bundle: true,
  format: 'esm',
})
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
  ['fflate', dirname(sidecar.resolve('fflate/package.json')), ['LICENSE']],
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
  // Only this worker runs the pinned fetchOver implementation. It checks
  // Request.body before reading even a known-size ArrayBuffer.
  inject: [join(runtime, 'packages/session/preview-upload-request.mjs')],
  format: 'esm',
  bundle: true,
  define: {
    VT_HASH: JSON.stringify(createHash('sha256').update(wasm).digest('hex')),
    VT_BYTES: String(wasm.byteLength),
    KERNEL_BYTES: String(readFileSync(join(assets, 'unkernel.wasm')).length),
  },
})

await build({
  entryPoints: [join(runtime, 'packages/session/environment.mjs')],
  outfile: join(pkg, 'dist/environment.mjs'),
  bundle: true,
  format: 'esm',
  external: ['./guest.mjs', './index.mjs'],
})

cpSync(
  join(runtime, 'packages/session/capabilities.mjs'),
  join(pkg, 'dist/capabilities.mjs'),
)
await build({
  entryPoints: [join(runtime, 'packages/session/composition.mjs')],
  outfile: join(pkg, 'dist/composition.mjs'),
  platform: 'browser',
  bundle: true,
  format: 'esm',
})
await build({
  entryPoints: [join(runtime, 'packages/session/framebuffer.mjs')],
  outfile: join(pkg, 'dist/framebuffer.mjs'),
  platform: 'browser',
  bundle: true,
  format: 'esm',
})
await build({
  entryPoints: [join(runtime, 'packages/session/review-egress.mjs')],
  outfile: join(pkg, 'dist/review-egress.mjs'),
  platform: 'browser',
  bundle: true,
  format: 'esm',
})
await build({
  entryPoints: [join(runtime, 'packages/session/peer-service.mjs')],
  outfile: join(pkg, 'dist/peer-service.mjs'),
  platform: 'browser',
  bundle: true,
  format: 'esm',
})
await build({
  entryPoints: [join(runtime, 'packages/session/preview.mjs')],
  outfile: join(pkg, 'dist/preview.mjs'),
  bundle: true,
  format: 'esm',
})
await build({
  entryPoints: Object.fromEntries(
    [
      ['shell', 'preview-shell'],
      ['ws', 'review-ws-shim'],
      ['entry', 'preview-entry'],
      ['potty-sw', 'preview-sw'],
    ].map(([name, module]) => [
      name,
      join(runtime, 'packages/session/' + module + '.mjs'),
    ]),
  ),
  outdir: join(pkg, 'dist/preview'),
  bundle: true,
  format: 'iife',
})

await build({
  entryPoints: [join(runtime, 'packages/network/connect-private.mjs')],
  outfile: join(repo, 'packages/network/dist/connect-private.mjs'),
  platform: 'browser',
  bundle: true,
  format: 'esm',
})

for (const name of ['unkernel-LICENSE-MIT', 'unkernel-THIRD-PARTY.md'])
  cpSync(join(assets, name), join(repo, 'packages/network/dist', name))

// Keep the browser and Node gateway entry points separate. Copy only their
// runtime dependencies, leaving the optional NetBird WASM assets in place.
for (const [name, modules] of Object.entries({
  network: [
    'index',
    'fetch',
    'server',
    'usage',
    'codex',
    'openai',
    'connect',
    'connect-wire',
    'connect-ws',
    'connect-proxy',
    'connect-proxy-ws',
    'review-gateway',
  ],
  netbird: [
    'index',
    'options',
    'network',
    'driver',
    'replies',
    'errors',
    'identity',
  ],
  'unkernel-netbird': ['index', 'publish', 'flows'],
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
