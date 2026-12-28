import { execFileSync } from 'node:child_process'
import { build } from 'esbuild'
import { cpSync, readFileSync, writeFileSync } from 'node:fs'

const out = 'dist/iroh'
cpSync('apps/workspace/iroh.html', out + '/index.html')
cpSync('packages/session/dist/guest', out + '/potty', { recursive: true })
cpSync('LICENSE', out + '/LICENSE')
writeFileSync(
  out + '/iroh.css',
  ['preview', 'iroh']
    .map((name) => readFileSync('apps/workspace/' + name + '.css', 'utf8'))
    .join('\n'),
)
await build({
  entryPoints: ['apps/workspace/src/iroh.ts'],
  bundle: true,
  format: 'esm',
  outfile: out + '/iroh.mjs',
})

// Record the WASM dependency tree separately from the native test server.
const crates = execFileSync(
  'cargo',
  [
    'tree',
    '--manifest-path',
    'examples/iroh/Cargo.toml',
    '--locked',
    '--target',
    'wasm32-unknown-unknown',
    '--edges',
    'normal',
    '--prefix',
    'none',
    '--format',
    '{p} ({l})',
  ],
  { encoding: 'utf8' },
)
  .trimEnd()
  .split('\n')
  .slice(1)
  .map((line) => line.replace(/ \(\*\)$/, ''))
writeFileSync(
  out + '/potty/iroh-crates.txt',
  [...new Set(crates)].sort().join('\n') + '\n',
)
