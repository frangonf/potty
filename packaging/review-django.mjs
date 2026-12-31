// Fixed offline fixture. Resolve only the declared packed SDK subpaths.
import { buildSync } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { trustedImage } from './review-images.mjs'

const repo = resolve(import.meta.dirname, '..')
const source = join(repo, 'examples/review-django')
const json = (path) => JSON.parse(readFileSync(path, 'utf8'))

function sdk(key) {
  const root = join(repo, 'packages/session')
  const entry = json(join(root, 'package.json')).publishConfig.exports[
    './' + key
  ]
  return join(root, entry.import)
}
const runtime = (name) => import(pathToFileURL(sdk(name)).href)
function nix(file, ...args) {
  return execFileSync(
    'nix-build',
    ['--no-out-link', 'nix/' + file + '.nix', ...args],
    { cwd: repo, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' },
  ).trim()
}

export async function buildWorkshop(root, { artifactOnly = false } = {}) {
  mkdirSync(root, { mode: 0o700 })
  const { packReview, inspectReview, buildDiskPlan } = await runtime('build')
  const { writeWorkshop } =
    await import('../examples/review-django/project.mjs')
  const project = join(root, 'project')
  await writeWorkshop(
    project,
    process.env.POTTY_REVIEW_DJANGO || nix('review-django'),
  )
  const bytes = packReview(project)
  const sha256 = hash('sha256', bytes)
  const result = { ...inspectReview(bytes), bytes: bytes.length, sha256 }
  writeFileSync(join(root, 'workshop.bin'), bytes)
  if (artifactOnly) return result
  const { image, profile } = trustedImage('fastapi')
  const disk = buildDiskPlan(image, '/python.erofs', profile)
  const site = join(root, 'site'),
    host = join(site, 'host')
  mkdirSync(host, { recursive: true })
  const { copyGuestAssets, copyPreviewAssets } = await runtime('assets')
  await copyGuestAssets(join(host, 'potty'))
  await copyPreviewAssets(join(site, 'preview'), {
    hostOrigin: 'https://owner.invalid',
  })
  writeFileSync(join(host, 'python.erofs'), image)
  writeFileSync(join(host, 'workshop.bin'), bytes)
  writeFileSync(
    join(host, 'config.json'),
    JSON.stringify({ disk, sha256, preview: 'https://{slot}.preview.invalid' }),
  )
  copyFileSync(join(source, 'lab.html'), join(host, 'index.html'))
  copyFileSync(join(source, 'lab.css'), join(host, 'lab.css'))
  buildSync({
    entryPoints: [join(source, 'lab.ts')],
    outfile: join(host, 'lab.js'),
    bundle: true,
    format: 'esm',
    alias: {
      '@potty/session/environment': sdk('environment'),
      '@potty/session/preview': sdk('preview'),
    },
  })
  return result
}
if (import.meta.main) {
  const { values } = parseArgs({
    options: { out: { type: 'string' }, serve: { type: 'boolean' } },
  })
  if (!values.out) throw Error('Use --out NEW_DIRECTORY [--serve]')
  const root = resolve(values.out)
  console.log(await buildWorkshop(root, { artifactOnly: !values.serve }))
  if (values.serve) {
    const { serveReview } = await import('./review-server.mjs')
    const site = await serveReview(join(root, 'site'))
    console.log('Workshop preview', site.origin)
    process.once('SIGINT', () => void site.close())
  }
}
