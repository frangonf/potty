import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { copyGuestAssets } from '@potty/session/assets'

// The operator supplies a trusted build of the Mosaic guest and its notices.
const source = process.argv[2]
if (!source) throw Error('Usage: node build.mjs <studio build directory>')
const program = await readFile(join(source, 'studio'))
if (!program.length || program.length > 16 * 1024 * 1024)
  throw Error('Expected the compact studio executable')
const notices = (await readdir(join(source, 'notices'))).filter((name) =>
  /^(SDL-[\d.]+|musl|zig)\.txt$/.test(name),
)
if (
  !notices.includes('musl.txt') ||
  !notices.some((name) => name.startsWith('SDL-'))
)
  throw Error('Missing guest notices')

for (const [file, lib] of [
  ['main.ts', 'dom'],
  ['worker.ts', 'webworker'],
])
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
      '--lib',
      'es2024,' + lib,
      file,
    ],
    { stdio: 'inherit' },
  )

await mkdir('dist')
execFileSync(
  'esbuild',
  [
    'main.ts',
    'worker.ts',
    '--bundle',
    '--platform=browser',
    '--format=esm',
    '--define:PROGRAM_SHA256=' + JSON.stringify(hash('sha256', program)),
    '--outdir=dist',
    '--metafile=inputs.json',
  ],
  { stdio: 'inherit' },
)
await copyGuestAssets('dist/potty')
await copyFile('index.html', 'dist/index.html')
await writeFile('dist/studio', program)
await mkdir('dist/notices')
await copyFile('LICENSE', 'dist/notices/Potty-LICENSE')
for (const name of notices)
  await copyFile(join(source, 'notices', name), join('dist/notices', name))
