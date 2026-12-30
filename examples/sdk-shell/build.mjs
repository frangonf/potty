import { execFileSync } from 'node:child_process'
import { copyFile } from 'node:fs/promises'
import { copyGuestAssets } from '@potty/session/assets'

execFileSync(
  'tsc',
  [
    '--strict',
    '--noEmit',
    '--noUncheckedIndexedAccess',
    '--target',
    'es2024',
    '--module',
    'esnext',
    '--moduleResolution',
    'bundler',
    '--jsx',
    'react-jsx',
    '--types',
    'react,react-dom',
    'app.tsx',
  ],
  { stdio: 'inherit' },
)
execFileSync(
  'esbuild',
  [
    'app.tsx',
    '--bundle',
    '--format=esm',
    '--platform=browser',
    '--jsx=automatic',
    '--outfile=dist/app.mjs',
    '--metafile=inputs.json',
  ],
  { stdio: 'inherit' },
)
await copyFile('index.html', 'dist/index.html')
await copyGuestAssets('dist/potty')
