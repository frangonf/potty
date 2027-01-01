import { build } from 'esbuild'
import { compile } from 'svelte/compiler'
import { hash } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve, sep } from 'node:path'

const here = import.meta.dirname
/** @param {string} path */
const text = (path) => readFileSync(path, 'utf8')

// Resolve every browser dependency from this fixture's own hoisted lock.
/** @param {string} input */
function notice(input) {
  const marker = sep + 'node_modules' + sep
  const path = resolve(input)
  if (!path.startsWith(here + marker))
    throw Error('Use the nested Svelte install for ' + input)
  const [name] = path.slice((here + marker).length).split(sep)
  if (!name || path.lastIndexOf(marker) !== here.length)
    throw Error('Review nested JavaScript dependency')
  const root = join(here, 'node_modules', name)
  const pkg = JSON.parse(text(join(root, 'package.json')))
  if (
    !['svelte', 'esm-env', 'clsx'].includes(pkg.name) ||
    pkg.license !== 'MIT'
  )
    throw Error('Review bundled dependency ' + pkg.name)
  const license = readdirSync(root).find((file) =>
    /^licen[cs]e(\.\w+)?$/i.test(file),
  )
  if (!license) throw Error('Missing license for ' + pkg.name)
  return [
    pkg.name + ' ' + pkg.version + ' (MIT)',
    text(join(root, license)),
  ].join('\n')
}

/**
 * @param {string} project New application directory
 * @param {string} native Trusted Nix output
 */
export async function writeWorkshop(project, native) {
  native = realpathSync(native)
  if (!/^\/nix\/store\/[a-z0-9]{32}-potty-review-django$/.test(native))
    throw Error('Expected the Django example Nix output')
  const dist = join(project, 'dist'),
    server = join(project, 'server')
  mkdirSync(project)
  mkdirSync(dist)
  mkdirSync(server)
  copyFileSync(join(here, 'app.json'), join(project, 'app.json'))
  for (const name of ['studio.css', 'index.html'])
    copyFileSync(join(here, name), join(dist, name))
  copyFileSync(join(here, 'workshops.py'), join(server, 'workshops.py'))
  for (const [name, sha256] of Object.entries({
    'modules.zip':
      '0dcea442e49734f3145007d54a5c3a2957a0cf41fbfcbe64e450cee9bca1c72a',
    capacity:
      '684a2b71f5784baee15033a577ae5bad0e588164ddbd1acea24d06158dbd5070',
  })) {
    const bytes = readFileSync(join(native, name))
    if (hash('sha256', bytes) !== sha256)
      throw Error('Use reviewed Nix input for ' + name)
    writeFileSync(join(server, name), bytes)
  }
  const main = join(here, 'main.mjs'),
    component = join(here, 'Workshop.svelte')
  const bundle = await build({
    entryPoints: [main],
    outfile: join(dist, 'studio.js'),
    platform: 'browser',
    format: 'esm',
    target: 'es2024',
    bundle: true,
    minify: true,
    metafile: true,
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'svelte',
        setup(context) {
          context.onLoad({ filter: /\.svelte$/ }, ({ path }) => {
            if (path !== component) throw Error('Unexpected Svelte input')
            const result = compile(text(path), {
              filename: 'Workshop.svelte',
              generate: 'client',
              dev: false,
            })
            if (result.warnings.length) throw Error(result.warnings[0]?.message)
            return { contents: result.js.code, loader: 'js', resolveDir: here }
          })
        },
      },
    ],
  })
  const licenses = new Set([text(join(here, '../../LICENSE'))])
  for (const path of Object.keys(bundle.metafile.inputs))
    if (![main, component].includes(resolve(path))) licenses.add(notice(path))
  const notices = join(native, 'notices')
  for (const name of readdirSync(notices).sort())
    licenses.add(name + '\n' + text(join(notices, name)))
  writeFileSync(join(dist, 'licenses.txt'), [...licenses].join('\n\n'))
  return project
}
