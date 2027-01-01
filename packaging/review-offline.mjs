// Trusted release step. There is deliberately no "serve this directory"
// or "add this workload" option. Only the product installer creates assets.
import { hash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { buildReviewSite } from './review-site.mjs'
import { imageRoot, reviewProfile } from './review-images.mjs'
import { precompressible } from './review-compression.mjs'

const stamp = '@@POTTY_MANIFEST_SHA256@@'
const digest = (data) => hash('sha256', data)
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))

// Include the review site's notices even though the launcher never needs
// the rest of the developer checkout. Omit redundant Brotli representations.
export function inventory(site, images) {
  const config = read(join(site, 'host/config.json'))
  const names = new Set([
    'host/index.html',
    'host/main.js',
    'host/review.css',
    'host/config.json',
    'host/LICENSE',
    'host/THIRD_PARTY.md',
    ...[
      'worker.mjs',
      'unkernel.wasm',
      'ghostty.wasm',
      'unkernel-LICENSE',
      'unkernel-LICENSE-MIT',
      'unkernel-THIRD-PARTY.md',
      'ghostty-LICENSE',
      'ghostty-THIRD_PARTY_NOTICES.md',
      'hashes-LICENSE',
      'fflate-LICENSE',
      'SOURCES.txt',
      'react-LICENSE',
      'react-dom-LICENSE',
      'scheduler-LICENSE',
    ].map((file) => 'host/potty/' + file),
    'preview/potty-sw.js',
    'preview/__potty/index.html',
    'preview/__potty/shell.js',
    'preview/__potty/entry.js',
    'preview/__potty/ws.js',
  ])
  for (const name of images) {
    const disk = config[name]
    if (
      !reviewProfile(name, disk.sha256, disk.bytes) ||
      disk.url !== '/' + name + '-' + disk.sha256.slice(0, 16) + '.erofs'
    )
      throw Error('Expected a reviewed ' + name + ' image')
    names.add('host' + disk.url)
  }
  const found = []
  for (const entry of readdirSync(site, {
    withFileTypes: true,
    recursive: true,
  })) {
    const file = join(entry.parentPath, entry.name)
    const name = relative(site, file).split(sep).join('/')
    if (
      entry.isDirectory() &&
      ['host', 'preview', 'host/potty', 'preview/__potty'].includes(name)
    )
      continue
    if (!entry.isFile() || lstatSync(file).nlink !== 1)
      throw Error('Expected regular installed files')
    if (
      name === 'headers.json' ||
      (name.startsWith('host/') &&
        name.endsWith('.br') &&
        precompressible(name.slice(4, -3)))
    )
      continue
    if (!names.delete(name) && !/^host\/module-[A-Z0-9]{8}\.js$/.test(name))
      throw Error('Unexpected installed asset')
    found.push(name)
  }
  if (names.size) throw Error('Missing installed assets')
  return found.sort()
}

export async function buildOfflineReview(
  out,
  { vite = false, fastapi = false, ...extra } = {},
) {
  if (
    typeof out !== 'string' ||
    !out ||
    Object.keys(extra).length ||
    typeof vite !== 'boolean' ||
    typeof fastapi !== 'boolean'
  )
    throw Error('Use --out NEW_DIRECTORY with optional --vite and --fastapi')
  const directory = resolve(out)
  const parent = dirname(directory)
  function fresh() {
    if (
      realpathSync(parent) !== parent ||
      lstatSync(directory, { throwIfNoEntry: false })
    )
      throw Error(
        'Choose a new directory in an existing, canonical release directory',
      )
  }
  fresh()
  const images = [
    'node',
    ...(fastapi ? ['fastapi'] : []),
    ...(vite ? ['vite'] : []),
  ]
  for (const image of images) {
    const stat = lstatSync(join(imageRoot(image), 'base.erofs'))
    if (!stat.isFile() || stat.size > 256 * 1024 * 1024)
      throw Error('Invalid runtime source')
  }
  const stage = mkdtempSync(join(parent, '.offline-'))
  const site = join(stage, 'site')
  const kit = join(stage, 'kit')
  try {
    await buildReviewSite(site, {
      host: 'https://owner.invalid',
      preview: 'https://{slot}.preview.invalid',
      vite,
      fastapi,
    })
    mkdirSync(kit, { mode: 0o700 })
    const config = join(site, 'host/config.json')
    const names = inventory(site, images)
    writeFileSync(config, JSON.stringify({ ...read(config), fileOnly: true }))
    const files = []
    let offset = 0
    const fd = openSync(join(kit, 'assets.bin'), 'wx', 0o600)
    try {
      for (const name of names) {
        const content = readFileSync(join(site, name))
        files.push({
          name,
          offset,
          bytes: content.length,
          sha256: digest(content),
        })
        writeFileSync(fd, content)
        offset += content.length
      }
    } finally {
      closeSync(fd)
    }
    const manifest =
      JSON.stringify(
        {
          version: 1,
          images,
          headers: read(join(site, 'headers.json')),
          files,
        },
        null,
        2,
      ) + '\n'
    const template = readFileSync(
      new URL('./review-offline-start.mjs', import.meta.url),
      'utf8',
    )
    if (template.split(stamp).length !== 2)
      throw Error('Expected a single release digest')
    const launcher = template.replace(stamp, digest(manifest))
    writeFileSync(join(kit, 'manifest.json'), manifest, {
      flag: 'wx',
      mode: 0o600,
    })
    writeFileSync(join(kit, 'start.mjs'), launcher, { flag: 'wx', mode: 0o600 })
    // Validate the sealed output under the same resource limits before
    // making the directory visible. Verification starts no listener.
    execFileSync(
      process.execPath,
      ['--permission', '--allow-fs-read=' + kit, 'start.mjs', '--verify'],
      { cwd: kit, env: {}, timeout: 30000, stdio: 'ignore' },
    )
    fresh()
    renameSync(kit, directory)
    return {
      directory,
      images,
      assetBytes: offset,
      launcherSha256: digest(launcher),
    }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const {
    values: { out, ...options },
  } = parseArgs({
    options: {
      out: { type: 'string' },
      vite: { type: 'boolean' },
      fastapi: { type: 'boolean' },
    },
  })
  console.log(JSON.stringify(await buildOfflineReview(out, options)))
}
