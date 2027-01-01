// Test-owned Pages Router SSR fixture. No user source directories or build commands.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { trustedImage } from './review-images.mjs'
import { publishReview } from '../services/reviews/store.ts'

const repo = resolve(import.meta.dirname, '..')
const source = join(repo, 'examples/review-next')
const json = (path) => JSON.parse(readFileSync(path, 'utf8'))

// Build in a fresh directory so Next.js cannot load local dotenv files,
// instrumentation or configuration from an existing application.
function compile(directory) {
  assert(process.platform === 'linux' && process.arch === 'x64')
  const modules = join(source, 'node_modules')
  const pkg = json(join(source, 'package.json'))
  for (const [name, version] of Object.entries(pkg.dependencies)) {
    assert.equal(json(join(modules, name, 'package.json')).version, version)
  }
  const swc = join(modules, '@next/swc-linux-x64-gnu')
  assert.equal(json(join(swc, 'package.json')).version, pkg.dependencies.next)
  assert(lstatSync(join(swc, 'next-swc.linux-x64-gnu.node')).isFile())
  for (const file of ['package.json', 'next.config.js', 'pages/index.jsx']) {
    assert(lstatSync(join(source, file)).isFile())
    cpSync(join(source, file), join(directory, file))
  }
  cpSync(modules, join(directory, 'node_modules'), {
    recursive: true,
    filter(path) {
      if (basename(path).startsWith('.')) return false
      assert(
        !lstatSync(path).isSymbolicLink(),
        'Install the example with its hoisted workspace lock',
      )
      return true
    },
  })
  // No network permission, package-manager executable, host configuration,
  // credentials or telemetry. Native SWC is a frozen build-time dependency.
  assert(!/[,"\n\r]/.test(directory))
  const options = [
    '--permission',
    '--allow-fs-read=/etc/alpine-release',
    '--allow-addons',
    '--allow-child-process',
    '--allow-worker',
    '--allow-fs-read="' + directory + '"',
    '--allow-fs-write="' + directory + '"',
    '--max-old-space-size=768',
  ].join(' ')
  execFileSync(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'build', '--webpack'],
    {
      cwd: directory,
      timeout: 180000,
      stdio: ['ignore', 2, 2],
      env: {
        NEXT_PRIVATE_OUTPUT_TRACE_ROOT: directory,
        HOME: directory,
        TMPDIR: directory,
        PATH: dirname(process.execPath),
        LANG: 'C.UTF-8',
        NODE_OPTIONS: options,
        NODE_ENV: 'production',
        CI: '1',
        NEXT_TELEMETRY_DISABLED: '1',
        NEXT_DISABLE_SWC_WASM: '1',
        NEXT_IGNORE_INCORRECT_LOCKFILE: '1',
        RAYON_NUM_THREADS: '1',
        UV_THREADPOOL_SIZE: '2',
      },
    },
  )
}

function notices(work, names) {
  const modules = join(work, 'node_modules')
  const lines = ['Night shift · dependency notices']
  function append(path) {
    lines.push(path, readFileSync(join(modules, path), 'utf8'))
  }
  for (const name of [...names].sort()) {
    const pkg = json(join(modules, name, 'package.json'))
    assert.equal(pkg.name, name)
    lines.push(name + ' ' + pkg.version + ' (' + pkg.license + ')')
    const files = readdirSync(join(modules, name))
      .filter((file) => /^(license|notice)(\.|$)/i.test(file))
      .sort()
    // The marker package declares MIT and belongs to the React project.
    // Its npm tarball does not carry a separate text.
    if (name === 'client-only') lines.push(pkg.homepage)
    else assert(files.length, 'Missing notice for ' + name)
    for (const file of files) append(join(name, file))
  }
  const compiled = 'next/dist/compiled'
  for (const file of readdirSync(join(modules, compiled), {
    recursive: true,
  }).sort())
    if (/^(license|notice)(\.|$)/i.test(basename(file)))
      append(join(compiled, file))
  return lines.join('\n\n')
}

// Webpack adds pages in completion order. Next.js looks them up by key.
/** @param {string} text */
export function orderedPages(text) {
  const entries = Object.entries(JSON.parse(text))
  return JSON.stringify(Object.fromEntries(entries.sort()), null, 2)
}

function stage(work, project) {
  const dist = join(work, 'build')
  const traced = join(dist, 'standalone')
  const target = join(project, 'server')
  const manifest = 'build/prerender-manifest.json'
  const prerender = json(join(traced, manifest))
  const secrets = Object.values(prerender.preview)
  assert.deepEqual(
    json(join(traced, 'build/server/preview-props.json')),
    prerender.preview,
  )
  assert.equal(secrets.length, 3)
  for (const secret of secrets)
    assert(typeof secret === 'string' && /^[a-f0-9]{32,64}$/.test(secret))
  delete prerender.preview
  mkdirSync(join(project, 'dist'), { recursive: true })
  copyFileSync(join(source, 'app.json'), join(project, 'app.json'))
  // The actual page and every /_next request are served by guest Linux.
  writeFileSync(
    join(project, 'dist/index.html'),
    '<!doctype html><title>Night shift</title><p>Start the guest to open the planner.</p>',
  )
  const packages = new Set(['scheduler'])
  function copy(directory, relative) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const from = join(directory, entry.name)
      const path = join(relative, entry.name)
      if (path === 'build/server/preview-props.json') continue
      if (entry.isDirectory()) {
        copy(from, path)
        continue
      }
      assert(entry.isFile(), 'Expected a regular standalone output: ' + path)
      if (/\.(?:map|nft\.json)$/.test(path)) continue
      const dependency = /^node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(path)
      if (dependency) packages.add(dependency[1])
      assert(
        !/\.(?:node|wasm|so|key|pem)$/.test(path),
        'Unexpected host binary: ' + path,
      )
      let bytes =
        path === manifest
          ? Buffer.from(JSON.stringify(prerender))
          : readFileSync(from)
      if (path === 'build/server/pages-manifest.json')
        bytes = Buffer.from(orderedPages(bytes.toString('utf8')))
      if (bytes.includes(work)) {
        assert(
          ['server.js', 'build/required-server-files.json'].includes(path),
          'Build path in ' + path,
        )
        bytes = Buffer.from(bytes.toString('utf8').replaceAll(work, '.'))
      }
      assert(
        !secrets.some((secret) => bytes.includes(secret)),
        'Build credentials in ' + path,
      )
      const to = join(target, path)
      mkdirSync(dirname(to), { recursive: true })
      writeFileSync(to, bytes, { flag: 'wx' })
    }
  }
  copy(traced, '')
  copy(join(dist, 'static'), 'build/static')
  copyFileSync(join(source, 'launch.cjs'), join(target, 'launch.cjs'))
  writeFileSync(join(project, 'dist/notices.txt'), notices(work, packages))
}

export function writeNext(root) {
  mkdirSync(root, { mode: 0o700 })
  const project = join(root, 'project')
  const work = mkdtempSync(join(root, 'compiler-'))
  try {
    compile(work)
    stage(work, project)
  } finally {
    rmSync(work, { force: true, recursive: true })
  }
  return project
}

export async function buildNext(root, { site = false } = {}) {
  const project = writeNext(root)
  const sdk = join(repo, 'packages/session')
  const entry = json(join(sdk, 'package.json')).publishConfig.exports['./build']
    .import
  const { packReview, inspectReview } = await import(
    pathToFileURL(join(sdk, entry)).href
  )
  const bytes = packReview(project)
  const sha256 = hash('sha256', bytes)
  const files = readdirSync(project, {
    recursive: true,
    withFileTypes: true,
  }).filter((e) => e.isFile() && e.parentPath !== project).length
  writeFileSync(join(root, 'next.bin'), bytes)
  let id = ''
  if (site) {
    // Use the ordinary packaged workspace and its public SDK exports.
    const directory = join(root, 'site')
    const { profile } = trustedImage('node')
    const { buildReviewSite } = await import('./review-site.mjs')
    await buildReviewSite(directory, {
      host: 'https://owner.invalid',
      preview: 'https://{slot}.preview.invalid',
    })
    const host = join(directory, 'host')
    assert.equal(json(join(host, 'config.json')).node.sha256, profile.sha256)
    id = publishReview(join(host, 'reviews'), bytes, {
      repository: 'examples/night-shift',
      pr: 262,
      sha: sha256.slice(0, 40),
      visibility: 'public',
      expiresAt: Date.now() + 86400000,
    }).id
  }
  return { ...inspectReview(bytes), bytes: bytes.length, sha256, files, id }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { out: { type: 'string' }, serve: { type: 'boolean' } },
  })
  if (!values.out) throw Error('Use --out NEW_DIRECTORY [--serve]')
  const root = resolve(values.out)
  const result = await buildNext(root, { site: values.serve })
  console.log(result)
  if (values.serve) {
    const { serveReview } = await import('./review-server.mjs')
    const server = await serveReview(join(root, 'site'))
    console.log('Night shift', server.origin + '/?review=' + result.id)
    process.once('SIGINT', () => void server.close())
  }
}
