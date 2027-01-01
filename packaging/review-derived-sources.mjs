// Private companion to the two ordinary runtime source kits. Inspect the
// installed Vite tree as data only, before fetching any additional sources.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import {
  copyFileSync,
  constants,
  openSync,
  closeSync,
  fstatSync,
  readSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { parseArgs } from 'node:util'
import { brotliDecompressSync } from 'node:zlib'
import { checksums, repo } from './portable.mjs'
import { matchClosure, noticeName, verifyImage } from './review-sources.mjs'
import { buildDiskPlan } from './review-disk.mjs'
import { buildReviewWarm, splitReviewWarm } from './review-warm.mjs'
import { orderedProfile, reviewProfile } from './review-images.mjs'

const runtime = 'examples/review-vite/runtime/'
const input = (file) => readFileSync(join(repo, file), 'utf8')
const json = (file) => JSON.parse(readFileSync(file, 'utf8'))
const sha = (bytes) => hash('sha256', bytes)
const arm = {
  '@esbuild/linux-arm64': ['esbuild', 'bin/esbuild'],
  '@rollup/rollup-linux-arm64-gnu': ['rollup', 'rollup.linux-arm64-gnu.node'],
}
const profiles = {
  node: 'branch-profile',
  fastapi: 'branch-fastapi-profile',
  vite: 'review-vite-profile',
  python: 'review-python-profile',
  hybrid: 'review-node-profile',
}
const profile = (name) =>
  JSON.parse(input('packaging/' + profiles[name] + '.json'))

// Deliberately support only the nested lock's exact registry entries. Do
// not interpret URLs, aliases or package-manager directives in the lock.
export function installedPackage(lock, directory, { name, version, license }) {
  assert.equal(name, directory)
  assert.match(name, /^(?:@[a-z0-9][a-z0-9_-]*\/)?[a-z0-9][a-z0-9._-]*$/)
  assert.match(version, /^\d+\.\d+\.\d+$/)
  assert(typeof license === 'string' && license.trim())
  const id = name + '@' + version
  const lines = lock.split('\n')
  const start = lines.indexOf('packages:')
  const end = lines.indexOf('snapshots:')
  assert(start >= 0 && end > start)
  assert.equal(lines.lastIndexOf('packages:'), start)
  assert.equal(lines.lastIndexOf('snapshots:'), end)
  const entries = lines
    .slice(start + 1, end)
    .join('\n')
    .trimEnd()
    .split(/\n(?=  \S)/)
  const match = entries.filter(
    (entry) =>
      entry.startsWith('  ' + id + ':\n') ||
      entry.startsWith("  '" + id + "':\n"),
  )
  assert.equal(match.length, 1, 'Expected one lock entry for ' + id)
  const resolutions = match[0]
    .split('\n')
    .filter((line) => line.startsWith('    resolution:'))
  assert.equal(resolutions.length, 1)
  const integrity =
    /^    resolution: \{integrity: (sha512-[A-Za-z0-9+/]{86}==)\}$/.exec(
      resolutions[0],
    )?.[1]
  assert(integrity, 'Missing canonical pnpm integrity for ' + id)
  const url =
    'https://registry.npmjs.org/' +
    name +
    '/-/' +
    basename(name) +
    '-' +
    version +
    '.tgz'
  return { name, version, license, integrity, url }
}

export function matchFiles(files, names, load) {
  const root = names[0]?.split('/')[0]
  assert.match(root, /^[a-zA-Z0-9_-]+$/)
  const remaining = new Set(files.keys())
  const result = []
  for (const name of names) {
    const [prefix, ...parts] = name.split('/')
    const path = parts.join('/')
    assert(
      prefix === root && remaining.delete(path),
      'Unexpected package member ' + name,
    )
    const bytes = files.get(path)
    assert(bytes.equals(load(name)), 'Installed bytes differ for ' + name)
    result.push({ path, bytes: bytes.length, sha256: sha(bytes) })
  }
  assert.equal(
    remaining.size,
    0,
    'Installed files missing from package archive',
  )
  return result
}

export function verifySiteDisk(name, bytes, plan, expected) {
  verifyImage(bytes, expected)
  const url = '/' + name + '-' + expected.sha256.slice(0, 16) + '.erofs'
  const { template, segments, ...disk } = plan
  const profile = segments ? orderedProfile(name, expected) : expected
  assert.deepEqual(disk, buildDiskPlan(bytes, url, profile.ranges))
  if (template !== undefined || segments !== undefined) {
    assert(template === undefined || segments === undefined)
    const pack = buildReviewWarm(
      bytes,
      disk,
      undefined,
      (template ?? segments).memoryMiB,
    )
    assert(pack)
    if (segments !== undefined) {
      const split = splitReviewWarm(disk, pack)
      assert.deepEqual(segments, split.segments)
      return { ...pack, ...split }
    }
    assert.deepEqual(template, pack.template)
    return { ...pack, files: undefined, segments: undefined }
  }
}

// Only accept disk identities already matched against the Nix outputs.
// Configuration comes from the operator. It cannot supply any input path.
export function siteProfiles(config) {
  function choose(name, ids) {
    const id = ids.find((id) => {
      const expected = profile(id)
      return (
        config[name]?.sha256 === expected.sha256 &&
        config[name]?.bytes === expected.bytes
      )
    })
    assert(id, 'Unknown installed ' + name + ' disk')
    return id
  }
  const selected = [['node', choose('node', ['node', 'hybrid'])]]
  if (config.vite !== undefined)
    selected.push(['vite', choose('vite', ['vite'])])
  if (config.fastapi !== undefined || config.fastapi512 !== undefined) {
    const python = choose('fastapi', ['fastapi', 'python'])
    if (config.fastapi512 !== undefined) choose('fastapi512', [python])
    selected.push(['fastapi', python])
  }
  return selected
}

// These disks can exceed the PR packer's 64 MiB limit. Bound by the
// independently checked image length, even when a file grows during a read.
export function readInstalled(path, limit) {
  assert(Number.isSafeInteger(limit) && limit > 0 && limit <= 1024 ** 3)
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const stat = fstatSync(fd)
    assert(stat.isFile() && stat.size > 0 && stat.size <= limit)
    const result = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < stat.size) {
      const count = readSync(fd, result, offset, stat.size - offset)
      assert(count > 0, 'Short runtime asset read')
      offset += count
    }
    assert.equal(fstatSync(fd).size, stat.size)
    return result
  } finally {
    closeSync(fd)
  }
}

export function verifyAsset(path, expected, requireSidecar = true) {
  assert(readInstalled(path, expected.length).equals(expected))
  const original = { bytes: expected.length, sha256: sha(expected) }
  const other = path + '.br'
  if (!requireSidecar && !lstatSync(other, { throwIfNoEntry: false }))
    return original
  // Incompressible pages can expand slightly. Never accept a different
  // decoded file, a second stream, a trailing byte or excess output.
  const br = readInstalled(other, expected.length + 4096)
  const { buffer, engine } = brotliDecompressSync(br, {
    maxOutputLength: expected.length,
    info: true,
  })
  assert(buffer.equals(expected))
  assert.equal(engine.bytesWritten, br.length)
  return { ...original, brBytes: br.length, brSha256: sha(br) }
}

export function verifyPacks(host, files) {
  return files.map(({ url, bytes }) => {
    assert(/^\/[0-9a-f]{64}\.pack$/.test(url))
    const file = url.slice(1)
    return { file, ...verifyAsset(join(host, file), bytes, false) }
  })
}

function siteImages(host, images) {
  assert(lstatSync(host).isDirectory())
  const config = JSON.parse(
    readInstalled(join(host, 'config.json'), 1024 ** 2).toString('utf8'),
  )
  const verified = {}
  const used = new Set()
  for (const [name, id] of siteProfiles(config)) {
    const expected = profile(id)
    const file = name + '-' + expected.sha256.slice(0, 16) + '.erofs'
    used.add(file)
    const bytes = readInstalled(join(host, file), expected.bytes)
    function verify(key, profile) {
      const pack = verifySiteDisk(name, bytes, config[key], profile)
      const packs =
        pack &&
        verifyPacks(
          host,
          pack.files ?? [{ url: pack.template.url, bytes: pack.bytes }],
        )
      for (const part of packs ?? []) {
        used.add(part.file)
        if (part.brBytes) used.add(part.file + '.br')
      }
      verified[key] = {
        packs,
        file,
        sha256: images[id].sha256,
        ...(pack?.files
          ? { segments: pack.segments }
          : { pack: pack?.template.sha256 }),
      }
    }
    verify(name, expected)
    if (name === 'fastapi' && config.fastapi512 !== undefined) {
      assert.equal(config.fastapi512.segments?.memoryMiB, 512)
      verify(
        'fastapi512',
        reviewProfile(name, expected.sha256, expected.bytes, 512),
      )
    }
  }
  for (const name of readdirSync(host))
    if (/\.(erofs|pack)(\.br)?$/.test(name))
      assert(used.has(name), 'Unverified runtime file in host directory')
  return verified
}

function nix(attribute, extra = []) {
  const file = execFileSync(
    'nix-build',
    [
      '--no-out-link',
      'nix/review-derived-sources.nix',
      '-A',
      attribute,
      ...extra,
    ],
    { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
  ).trim()
  return json(file)
}

function layers(index) {
  const base = json(index.base)
  assert.deepEqual(
    base.source,
    JSON.parse(input('devenv.lock')).nodes.nixpkgs.locked,
  )
  const images = {}
  for (const [name, parent, closure] of [
    ['vite', 'node', 'node'],
    ['hybrid', 'node', 'node'],
    ['python', 'fastapi', 'python'],
  ]) {
    const parentDir = base[parent]
    const derivedDir = index[name]
    const parentDisk = verifyImage(
      readFileSync(join(parentDir, 'base.erofs')),
      profile(parent),
    )
    const disk = verifyImage(
      readFileSync(join(derivedDir, 'base.erofs')),
      profile(name),
    )
    const inherited = (file) => {
      const current = readFileSync(join(derivedDir, file))
      assert(
        current.equals(readFileSync(join(parentDir, file))),
        'Changed inherited inventory ' + file,
      )
      return current
    }
    const paths = matchClosure(
      inherited(closure + '-closure.txt').toString(),
      base.packages,
    )
    images[parent] = parentDisk
    images[name] = { ...disk, parent, paths }
    if (name === 'python')
      images.python.licenseInventory = sha(inherited('python-licenses.json'))
  }
  return images
}

function packages(tree) {
  assert.deepEqual(readdirSync(tree).sort(), ['node_modules', 'serve.mjs'])
  assert.equal(
    readFileSync(join(tree, 'serve.mjs'), 'utf8'),
    input(runtime + 'serve.mjs'),
  )
  const lock = input(runtime + 'pnpm-lock.yaml')
  const modules = join(tree, 'node_modules')
  const directories = readdirSync(modules)
    .sort()
    .flatMap((name) => {
      assert(lstatSync(join(modules, name)).isDirectory())
      return name.startsWith('@')
        ? readdirSync(join(modules, name))
            .sort()
            .map((part) => name + '/' + part)
        : [name]
    })
  const results = directories.map((name) => {
    const dir = join(modules, name)
    assert(lstatSync(dir).isDirectory())
    const manifest = json(join(dir, 'package.json'))
    return installedPackage(lock, name, manifest)
  })
  const version = (name) => results.find((item) => item.name === name)?.version
  assert.equal(
    version('vite'),
    JSON.parse(input(runtime + 'package.json')).dependencies.vite,
  )
  for (const [name, [source, binary]] of Object.entries(arm)) {
    assert(version(name) && version(name) === version(source))
    const bytes = readFileSync(join(modules, name, binary))
    assert.equal(bytes.readUInt32BE(), 0x7f454c46)
    assert.equal(bytes.readUInt16LE(18), 183)
  }
  return results
}

// Read only named archive members to stdout. Never extract npm or project
// archives to disk, import package code, or execute dependency installers.
function members(tool, file) {
  const run = (...args) =>
    execFileSync(tool, args, { maxBuffer: 32 * 1024 * 1024, timeout: 60000 })
  const names = run('-tf', file)
    .toString()
    .trimEnd()
    .split('\n')
    .filter((name) => !name.endsWith('/'))
  const load = (...entries) => {
    for (const entry of entries)
      assert(
        /^[a-zA-Z0-9_@+][a-zA-Z0-9_./+@ -]*$/.test(entry) &&
          !entry.split('/').includes('..'),
      )
    return run('-xOf', file, '--', ...entries)
  }
  return { names, load }
}

function collect(target, index, report) {
  const releases = report.packages.map(({ url, integrity }) => ({
    url,
    integrity,
  }))
  const { npm, projects } = nix('sources', [
    '--argstr',
    'releases',
    JSON.stringify(releases),
  ])
  assert.equal(npm.length, releases.length)
  mkdirSync(target, { mode: 0o700 })
  const copy = (from, to) => {
    const dest = join(target, to)
    mkdirSync(dirname(dest), { recursive: true })
    copyFileSync(from, dest)
  }
  for (const name of [
    'LICENSE',
    'devenv.lock',
    'nix/branch.nix',
    'nix/toolchain.nix',
    'nix/review-python.nix',
    'nix/review-node.nix',
    'packaging/review-node-order.json',
    'packaging/review-django-profile.json',
    'nix/review-vite.nix',
    'nix/review-derived-sources.nix',
    'nix/review-sources.nix',
    ...Object.values(profiles).map((name) => 'packaging/' + name + '.json'),
    ...[
      'package.json',
      'pnpm-lock.yaml',
      'pnpm-workspace.yaml',
      'serve.mjs',
    ].map((file) => runtime + file),
  ])
    copy(join(repo, name), name)
  for (const name of ['python-closure.txt', 'python-licenses.json'])
    copy(join(index.python, name), name)
  copy(join(index.vite, 'node-closure.txt'), 'node-closure.txt')

  const notices = (name, archive, required = true) => {
    const entries = archive.names.filter(
      (path) => noticeName(basename(path)) || basename(path) === 'PATENTS',
    )
    if (!entries.length && !required) return
    assert(entries.length, 'Missing notice for ' + name)
    const file = 'notices/' + name + '.txt'
    const text = archive.load(...entries)
    assert(text.length)
    writeFileSync(join(target, file), text)
    return { file, entries }
  }
  mkdirSync(join(target, 'notices'))
  const modules = join(index.tree, 'node_modules')
  const go = readFileSync(join(modules, '@esbuild/linux-arm64/bin/esbuild'))
  report.projects = projects.map(
    ({ name, version, url, file: source, sha256 }) => {
      if (name === 'go') assert(go.includes('go' + version))
      else if (name === 'golang-x-sys')
        assert(go.includes('golang.org/x/sys\t' + version))
      else
        assert(
          report.packages.some(
            (item) => item.name === name && item.version === version,
          ),
        )
      assert.equal(sha(readFileSync(source)), sha256)
      const file = 'sources/' + basename(source).slice(33)
      copy(source, file)
      const notice = notices(name, members(index.archive, source))
      return { name, version, url, sha256, file, notice }
    },
  )
  report.packages = report.packages.map((pkg, i) => {
    const source = npm[i]
    const bytes = readFileSync(source)
    assert.equal('sha512-' + hash('sha512', bytes, 'base64'), pkg.integrity)
    const id = pkg.name.replace('/', '-') + '-' + pkg.version
    const file = 'npm/' + id + '.tgz'
    copy(source, file)
    const archive = members(index.archive, source)
    const folder = join(modules, pkg.name)
    const installed = new Map()
    for (const entry of readdirSync(folder, { recursive: true })) {
      const path = join(folder, entry)
      const stat = lstatSync(path)
      if (stat.isDirectory()) continue
      assert(stat.isFile())
      installed.set(entry, readFileSync(path))
    }
    const files = matchFiles(installed, archive.names, (name) =>
      archive.load(name),
    )
    const project =
      arm[pkg.name]?.[0] ??
      (projects.some((p) => p.name === pkg.name) ? pkg.name : undefined)
    const notice = notices(id, archive, pkg.name !== '@esbuild/linux-arm64')
    assert(notice || project === 'esbuild')
    return { ...pkg, file, sha256: sha(bytes), project, notice, files }
  })
  writeFileSync(
    join(target, 'inventory.json'),
    JSON.stringify(report, null, 2) + '\n',
  )
  writeFileSync(
    join(target, 'README.txt'),
    [
      'Private Potty derived image inventory. Keep private pending distribution review.',
      'Use with both source kits described in docs/review-sources.md in the Potty checkout.',
      'Match parent disk hashes and inherited paths in inventory.json to the layer kit.',
      'The hybrid Node image repacks the same closure according to nix/review-node.nix.',
      'The Python image changes trusted .pyc files according to nix/review-python.nix.',
      'The Vite image adds serve.mjs and the verified npm files under /opt/vite.',
      'Each package lists its checksum, source tarball, installed files and notice members.',
      'For @esbuild/linux-arm64 see also the esbuild, go and golang-x-sys project notices.',
      'Archive notice matches can include unrelated fixtures and miss inline attributions.',
      'Rebuilding the native binaries from upstream source has not been verified.',
      'Verify the kit using sha256sum --check SHA256SUMS in this directory.',
    ].join('\n') + '\n',
  )
  return checksums(target)
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { index: { type: 'boolean' }, host: { type: 'string' } },
  })
  const [target] = positionals
  if (
    values.index
      ? positionals.length
      : positionals.length !== 1 || !isAbsolute(target)
  )
    throw Error(
      'Usage: node packaging/review-derived-sources.mjs [--host HOST_DIRECTORY] (--index | ABSOLUTE_NEW_DIRECTORY)',
    )
  const index = nix('index')
  const images = layers(index)
  const report = {
    source: json(index.base).source,
    images,
    packages: packages(index.tree),
  }
  if (values.host !== undefined) {
    assert(values.host)
    report.host = siteImages(values.host, images)
  }
  console.log(
    JSON.stringify(
      values.index ? report : collect(target, index, report),
      null,
      2,
    ),
  )
}
