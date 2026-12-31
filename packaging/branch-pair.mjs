// Separate loopback-only experiment. Keep ordinary branch packages free of
// the optional Iroh module and relay policy.
import { build } from 'esbuild'
import { hash } from 'node:crypto'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildNotes } from '../examples/branch/build.mjs'
import { packageBranch } from './branch.mjs'
import { serveBranch } from './branch-server.mjs'
import { startRelay } from './iroh-server.mjs'

export async function servePairedBranch() {
  const base = process.env.POTTY_BRANCH_BASE
  if (!base)
    throw Error('Set POTTY_BRANCH_BASE to the branch preview Nix image')
  const root = 'dist/branch-pair'
  const host = join(root, 'host')
  const {
    define,
    port,
    inventory: inputs,
  } = await packageBranch(await buildNotes('node'), base, root)
  if (port !== 3000) throw Error('The local lab publishes only guest port 3000')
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
    define,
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
  writeFileSync(
    join(root, 'inputs.json'),
    JSON.stringify(inputs, null, 2) + '\n',
  )
  return serveBranch(root, undefined, startRelay)
}

if (import.meta.main) {
  const lab = await servePairedBranch()
  console.log('Open the paired preview in two tabs at ' + lab.host)
  process.once('SIGINT', lab.close)
  process.once('SIGTERM', lab.close)
}
