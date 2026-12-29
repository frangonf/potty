import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const out = 'dist/preview'
mkdirSync(out, { recursive: true })
for (const [file, target] of [
  ['apps/workspace/preview.html', 'index.html'],
  ['apps/workspace/preview.css', 'preview.css'],
  ['packages/session/dist/guest', 'potty'],
  ['LICENSE', 'LICENSE'],
  ['services/preview/_headers', '_headers'],
]) {
  cpSync(file, join(out, target), { recursive: true })
}
function binary(name, path) {
  const bytes = readFileSync(path)
  if (
    bytes.length < 64 ||
    bytes.toString('hex', 0, 6) !== '7f454c460201' ||
    bytes.readUInt16LE(18) !== 183
  )
    throw Error('Expected Linux ARM64 ELF')
  const url = '/' + name + '.bin'
  writeFileSync(join(out, url), bytes)
  return {
    name: 'dispatch',
    url,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
}
const builds = [
  binary('before', process.argv[2]),
  binary('after', process.argv[3]),
]
writeFileSync(join(out, 'builds.json'), JSON.stringify(builds, null, 2) + '\n')
await build({
  entryPoints: ['apps/workspace/src/preview.ts'],
  bundle: true,
  format: 'esm',
  outfile: join(out, 'preview.mjs'),
  define: {
    PREVIEW_BUILDS: JSON.stringify(builds),
    PREVIEW_CSS: JSON.stringify(
      readFileSync('apps/workspace/preview.css', 'utf8'),
    ),
  },
})
