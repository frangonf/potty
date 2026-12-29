// Separate loopback-only experiment. Keep ordinary branch packages free of
// the optional Iroh module and relay policy.
import { build } from 'esbuild'
import { hash } from 'node:crypto'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { packageBranch, readManifest } from './branch.mjs'
import { nodePrefetch } from './branch-profile.mjs'
import profile from './branch-profile.json' with { type: 'json' }
import { serveBranch } from './branch-server.mjs'
import { startRelay } from './iroh-server.mjs'

export async function servePairedBranch() {
  const base = process.env.POTTY_BRANCH_BASE
  if (!base)
    throw Error('Set POTTY_BRANCH_BASE to the branch preview Nix image')
  const root = 'dist/branch-pair'
  const host = join(root, 'host')
  await import('../examples/branch/build.mjs')
  const { argv, port } = readManifest(
    readFileSync('dist/branch-app/app.json', 'utf8'),
  )
  if (port !== 3000) throw Error('The local lab publishes only guest port 3000')
  await packageBranch('dist/branch-app', base, root)
  const inventory = join(root, 'inputs.json')
  const inputs = JSON.parse(readFileSync(inventory, 'utf8'))
  const { server, image } = inputs
  const iroh = [
    'iroh.css',
    'potty/iroh.js',
    'potty/iroh_bg.wasm',
    'potty/iroh-crates.txt',
  ]
  for (const file of iroh)
    copyFileSync(join('dist/iroh', file), join(host, file))
  copyFileSync('apps/workspace/branch-pair.html', join(host, 'index.html'))
  await build({
    entryPoints: [
      'apps/workspace/src/branch-pair.ts',
      'apps/workspace/src/branch-pair-worker.ts',
    ],
    bundle: true,
    format: 'esm',
    outExtension: { '.js': '.mjs' },
    outdir: host,
    define: {
      DISTRO: JSON.stringify('/' + image.file),
      APP: JSON.stringify({
        url: '/' + server.file,
        sha256: server.sha256,
        argv,
        port,
        prefetch: nodePrefetch(argv[0], image.sha256, profile),
      }),
    },
  })
  inputs.pairing = [
    ...iroh,
    'index.html',
    'branch-pair.mjs',
    'branch-pair-worker.mjs',
  ].map((file) => {
    const bytes = readFileSync(join(host, file))
    return { file, bytes: bytes.length, sha256: hash('sha256', bytes) }
  })
  writeFileSync(inventory, JSON.stringify(inputs, null, 2) + '\n')
  return serveBranch(root, undefined, startRelay)
}

if (import.meta.main) {
  const lab = await servePairedBranch()
  console.log('Open the paired preview in two tabs at ' + lab.host)
  process.once('SIGINT', lab.close)
  process.once('SIGTERM', lab.close)
}
