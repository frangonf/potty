import { build } from 'esbuild'
import { mkdirSync, cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { repo } from './portable.mjs'
const app = join(repo, 'apps/workspace')
const out = join(repo, 'dist/workspace')
mkdirSync(out, { recursive: true })
cpSync(join(app, 'index.html'), join(out, 'index.html'))
cpSync(join(repo, 'packages/session/dist/guest'), join(out, 'potty'), {
  recursive: true,
})
for (const name of ['react', 'react-dom'])
  cpSync(
    join(repo, 'node_modules', name, 'LICENSE'),
    join(out, name + '-LICENSE'),
  )
writeFileSync(
  join(out, 'workspace.css'),
  [join(repo, 'apps/web/app.css'), join(app, 'workspace.css')]
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n'),
)
await build({
  entryPoints: [join(app, 'workspace.jsx')],
  format: 'esm',
  external: ['./config.mjs'],
  bundle: true,
  minify: true,
  outfile: join(out, 'workspace.mjs'),
})
cpSync(join(app, 'config.mjs'), join(out, 'config.mjs'))
