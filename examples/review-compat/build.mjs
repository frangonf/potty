import { buildSync } from 'esbuild'
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve, sep } from 'node:path'

const source = import.meta.dirname
const text = (file) => readFileSync(file, 'utf8')

// Include exact license texts from the installed graph, down to nested
// versions. Refuse an accidental resolution outside this example's lock.
function notice(input) {
  const prefix = join(source, 'node_modules') + sep
  const path = resolve(input)
  if (!path.startsWith(prefix))
    throw Error('Use the nested compatibility lockfile')
  const marker = sep + 'node_modules' + sep
  const start = path.lastIndexOf(marker) + marker.length
  const module = path.slice(start).split(sep)
  const directory = join(
    path.slice(0, start),
    ...module.slice(0, module[0].startsWith('@') ? 2 : 1),
  )
  const pkg = JSON.parse(text(join(directory, 'package.json')))
  const license = readdirSync(directory).find((s) =>
    /^licen[cs]e(\.\w+)?$/i.test(s),
  )
  if (!license || !['MIT', 'ISC', 'BSD-3-Clause'].includes(pkg.license))
    throw Error('Review the notice for ' + pkg.name)
  return (
    pkg.name +
    '@' +
    pkg.version +
    ' (' +
    pkg.license +
    ')\n' +
    text(join(directory, license))
  )
}

export function writeParcelBoard(output, compat) {
  const server = join(output, 'server')
  const dist = join(output, 'dist')
  const assets = join(server, 'static')
  mkdirSync(assets, { recursive: true })
  mkdirSync(dist)
  copyFileSync(join(source, 'app.json'), join(output, 'app.json'))
  copyFileSync(join(source, 'index.html'), join(dist, 'index.html'))
  copyFileSync(join(source, 'board.css'), join(assets, 'board.css'))
  copyFileSync(join(compat, 'files'), join(server, 'files'))
  writeFileSync(join(assets, 'sample.txt'), '0123456789')
  const notices = new Set([
    'Go runtime and standard library (BSD-3-Clause)\n' +
      text(join(compat, 'notices/Go-LICENSE')),
  ])
  for (const entry of ['events', 'parcels', 'board']) {
    const client = entry === 'board'
    const main = join(source, entry + '.mjs')
    const result = buildSync({
      entryPoints: [main],
      outfile: client ? join(assets, 'board.js') : join(server, entry + '.cjs'),
      platform: client ? 'browser' : 'node',
      format: client ? 'esm' : 'cjs',
      bundle: true,
      minify: true,
      metafile: true,
      define: {
        'process.env.NODE_ENV': '"production"',
        __VUE_OPTIONS_API__: 'false',
        __VUE_PROD_DEVTOOLS__: 'false',
        __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
      },
    })
    for (const input of Object.keys(result.metafile.inputs))
      if (resolve(input) !== main) notices.add(notice(input))
  }
  writeFileSync(join(dist, 'licenses.txt'), [...notices].sort().join('\n\n'))
  return output
}
