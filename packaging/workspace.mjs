import { build } from 'esbuild'
import { mkdirSync, cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { repo } from './portable.mjs'
import { createHash } from 'node:crypto'
import { readInventory, renderInventory } from './alpine-inventory.mjs'
import { sourceNotice } from './sources.mjs'
import { alpine } from '../dist/runtime/apps/workspace/alpine.mjs'
const app = join(repo, 'apps/workspace')
const netbird = process.argv.includes('--netbird')
const out = join(repo, netbird ? 'dist/netbird' : 'dist/workspace')
mkdirSync(out, { recursive: true })
cpSync(
  join(app, netbird ? 'netbird.html' : 'index.html'),
  join(out, 'index.html'),
)
// Copy the specific files individually so a rebuild can replace the
// read-only Go runtime from the Nix store.
if (netbird) {
  const { fetchDistro } = await import('unkernel')
  const image = readFileSync(
    await fetchDistro('alpine', {
      cacheDir:
        process.env.UNKERNEL_CACHE_DIR || join(repo, 'dist/unkernel-cache'),
    }),
  )
  if (createHash('sha256').update(image).digest('hex') !== alpine.sha256)
    throw Error('Unexpected Unkernel Alpine image')
  mkdirSync(join(out, 'potty'), { recursive: true })
  writeFileSync(join(out, 'potty', alpine.file), image)
  writeFileSync(
    join(out, 'potty/alpine-PACKAGES.txt'),
    renderInventory(readInventory()),
  )
  for (const name of [
    'netbird.mjs',
    'netbird-worker.mjs',
    'wasm_exec.mjs',
    'netbird.wasm',
    'go-LICENSE',
    'netbird-LICENSE',
    'netbird-modules.txt',
    'netbird-THIRD-PARTY.txt',
  ])
    cpSync(join(repo, 'dist/netbird-assets', name), join(out, 'potty', name))
}
cpSync(join(repo, 'packages/session/dist/guest'), join(out, 'potty'), {
  recursive: true,
})
cpSync(join(repo, 'LICENSE'), join(out, 'LICENSE'))
for (const name of ['react', 'react-dom'])
  cpSync(
    join(repo, 'node_modules', name, 'LICENSE'),
    join(out, name + '-LICENSE'),
  )
writeFileSync(
  join(out, 'workspace.css'),
  [
    join(repo, 'apps/web/app.css'),
    join(app, 'workspace.css'),
    join(app, 'saved-projects.css'),
  ]
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n'),
)
await build({
  entryPoints: [join(app, 'src/workspace.tsx')],
  format: 'esm',
  external: ['./config.mjs'],
  bundle: true,
  minify: true,
  define: { NETBIRD_BUILD: JSON.stringify(netbird) },
  outfile: join(out, 'workspace.mjs'),
})
if (!netbird) {
  for (const name of ['review.html', 'review.css'])
    cpSync(join(app, name), join(out, name))
  await build({
    entryPoints: [join(app, 'src/review.tsx')],
    format: 'esm',
    bundle: true,
    minify: true,
    outfile: join(out, 'review.mjs'),
  })
}
cpSync(
  join(repo, 'dist/runtime/apps/workspace/config.mjs'),
  join(out, 'config.mjs'),
)
