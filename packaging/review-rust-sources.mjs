// Operator-only supplement to the ARM64 runtime source kit. All tools and
// executable inputs come from the pinned Nix expression, never from a kit.
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { checksums, repo } from './portable.mjs'
import { noticeName, verifyImage } from './review-sources.mjs'

const sha256 = (bytes) => hash('sha256', bytes)
const read = (file) => readFileSync(file, 'utf8')
const registry = 'registry+https://github.com/rust-lang/crates.io-index'

function unique(items, predicate) {
  const found = items.filter(predicate)
  if (found.length !== 1) throw Error('Expected exactly one matching record')
  return found[0]
}

// Keep the raw Cargo Auditable graph, including build-only packages and
// multiple versions of a crate. Inspect the ELF without loading it.
export function cargoGraph(binary, sections, version) {
  const match = unique(
    sections
      .split('\n')
      .map((line) =>
        line.match(
          /^\s*\[\s*\d+\]\s+\.dep-v0\s+PROGBITS\s+[0-9a-f]+\s+([0-9a-f]+)\s+([0-9a-f]+)\s/i,
        ),
      ),
    Boolean,
  )
  const offset = parseInt(match[1], 16)
  const length = parseInt(match[2], 16)
  if (!length || offset + length > binary.length) throw Error('Bad ELF range')
  const data = inflateSync(binary.subarray(offset, offset + length), {
    maxOutputLength: 1024 * 1024,
  })
  const { packages } = JSON.parse(data)
  const root = unique(packages, (p) => p.root)
  if (
    root.name !== 'temporal_capi' ||
    root.version !== version ||
    root.source !== 'local'
  )
    throw Error('Unexpected root crate')
  const seen = new Set()
  const pending = [packages.indexOf(root)]
  while (pending.length) {
    const index = pending.pop()
    if (seen.has(index)) continue
    const p = packages[index]
    if (
      !Number.isInteger(index) ||
      !p ||
      typeof p.name !== 'string' ||
      !/^[a-zA-Z0-9_-]+$/.test(p.name) ||
      !/^\d+\.\d+\.\d+[a-zA-Z0-9.+-]*$/.test(p.version) ||
      !['local', 'crates.io'].includes(p.source) ||
      ![undefined, 'build'].includes(p.kind)
    )
      throw Error('Unexpected Cargo metadata')
    seen.add(index)
    for (const dep of p.dependencies ?? []) pending.push(dep)
  }
  if (seen.size !== packages.length) throw Error('Disconnected Cargo graph')
  return packages
}

export function bindCrates(packages, lock, manifests) {
  return packages.map((pkg) => {
    const match = (p) => p.name === pkg.name && p.version === pkg.version
    const entry = unique(lock, match)
    const manifest = unique(manifests, match)
    const remote = pkg.source === 'crates.io'
    if (
      manifest.source !== pkg.source ||
      entry.source !== (remote ? registry : undefined) ||
      entry.checksum !== manifest.checksum ||
      (remote && !/^[0-9a-f]{64}$/.test(entry.checksum)) ||
      typeof manifest.license !== 'string' ||
      !manifest.license.trim() ||
      !manifest.notices.length
    )
      throw Error('Unmatched Cargo evidence for ' + pkg.name)
    return { ...pkg, ...manifest }
  })
}

export function copyNotices(index, target, record) {
  const { source, workspaceNotices, manifest } = record
  const directory = workspaceNotices ? '.' : dirname(manifest)
  const from = join(source === 'local' ? index.src : index.vendor, directory)
  const to = join('notices', source, directory)
  mkdirSync(join(target, to), { recursive: true })
  return readdirSync(from)
    .filter((name) => noticeName(name) && lstatSync(join(from, name)).isFile())
    .sort()
    .map((name) => {
      // Multiple crates may point to the same read-only workspace texts.
      const file = join(target, to, name)
      if (!existsSync(file)) copyFileSync(join(from, name), file)
      return join(to, name)
    })
}

export function checkCompiler(binary, version, commit, reportCommit) {
  if (
    !/^[a-f0-9]{40}$/.test(commit) ||
    commit !== reportCommit ||
    !binary.includes('rustc version ' + version + ' (' + commit.slice(0, 9)) ||
    !binary.includes('/rustc/' + commit + '/library/std/')
  )
    throw Error('Rust compiler identities disagree')
}

export function layerBinding({ output, src, vendor, version }, image, layers) {
  const name = 'temporal_capi-' + version
  const { node } = layers.images
  const pkg = unique(layers.packages, (p) => p.outputs.includes(output))
  if (
    image.sha256 !== node.sha256 ||
    image.bytes !== node.bytes ||
    unique(node.paths, (p) => p.output === output).name !== name ||
    pkg.name !== name ||
    pkg.sources.length !== 2 ||
    pkg.sources[0] !== src ||
    pkg.sources[1] !== vendor
  )
    throw Error('Layer kit disagrees with ARM64 guest')
  return [src, vendor].map((input) => {
    const row = unique(layers.inputs, (item) => item.input === input)
    const file = 'inputs/' + basename(input) + '.tar.gz'
    if (row.file !== file) throw Error('Unexpected layer source path')
    return { input, file }
  })
}

function collect(index, kit, target) {
  const { output, node, readelf, dump, compiler } = index
  const disk = join(node, 'base.erofs')
  const profile = JSON.parse(read(join(repo, 'packaging/branch-profile.json')))
  const image = verifyImage(readFileSync(disk), profile)
  const path = join(output, 'lib/libtemporal_capi.so')
  const binary = readFileSync(path)
  const guest = execFileSync(dump, ['--cat', '--path=' + path, disk], {
    maxBuffer: 8 * 1024 * 1024,
  })
  if (
    !read(join(node, 'node-closure.txt')).split('\n').includes(output) ||
    !guest.equals(binary) ||
    binary.readUInt16LE(18) !== 183 // ELF EM_AARCH64
  )
    throw Error('Expected the same ARM64 library in the disk and closure')
  const sections = execFileSync(readelf, ['-SW', path], { encoding: 'utf8' })
  const packages = cargoGraph(binary, sections, index.version)

  function member(name, limit) {
    const file = join(kit, name)
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.size > limit || realpathSync(file) !== file)
      throw Error('Expected a regular kit file at ' + name)
    return readFileSync(file)
  }
  const sums = member('SHA256SUMS', 1024 * 1024)
  const lines = sums.toString().split('\n')
  function verified(name) {
    const bytes = member(name, 64 * 1024 * 1024)
    if (!lines.includes(sha256(bytes) + '  ' + name))
      throw Error('Layer kit checksum mismatch for ' + name)
    return bytes
  }
  const inventory = verified('inventory.json')
  const layers = JSON.parse(inventory)
  if (
    layers.source.rev !== index.source.rev ||
    layers.source.narHash !== index.source.narHash ||
    layers.source.url !== index.source.url
  )
    throw Error('Mismatched nixpkgs input')
  const inputs = layerBinding(index, image, layers)
  for (const input of inputs) input.sha256 = sha256(verified(input.file))

  mkdirSync(target, { mode: 0o700 })
  for (const directory of ['inputs', 'notices', 'nix', 'packaging'])
    mkdirSync(join(target, directory))
  const evidence = JSON.parse(
    execFileSync(
      index.python,
      ['-ISB', join(repo, 'packaging/review-rust-material.py')],
      {
        input: JSON.stringify({ inputs, kit, target, compiler, packages }),
        timeout: 180_000,
      },
    ),
  )
  checkCompiler(
    binary,
    compiler.version,
    evidence.commit,
    evidence.reportCommit,
  )
  for (const record of evidence.manifests)
    record.notices = copyNotices(index, target, record)
  const crates = bindCrates(packages, evidence.lock, evidence.manifests)
  for (const input of [compiler.src, ...compiler.patches])
    copyFileSync(input, join(target, 'inputs', basename(input)))
  for (const name of [
    'LICENSE',
    'devenv.lock',
    'nix/review-rust-sources.nix',
    'packaging/review-rust-material.py',
    'packaging/review-rust-sources.mjs',
  ])
    copyFileSync(join(repo, name), join(target, name))
  const report = {
    source: index.source,
    image,
    layers: { inventory: sha256(inventory), checksums: sha256(sums), inputs },
    library: { path, sha256: sha256(binary), flags: index.cargoBuildFlags },
    compiler: {
      ...compiler,
      commit: evidence.commit,
      sourceSha256: evidence.sourceSha256,
      reportArchiveSha256: evidence.reportArchiveSha256,
      reportMember: evidence.reportMember,
    },
    crates,
  }
  writeFileSync(
    join(target, 'inventory.json'),
    JSON.stringify(report, null, 2) + '\n',
  )
  writeFileSync(
    join(target, 'README.txt'),
    [
      'Private ARM64 Node source supplement for libtemporal_capi.so',
      'Keep with the exact layer kit identified in inventory.json.',
      'The two layer input archives contain the workspace and vendored crates.',
      'inputs/ adds the locked compiler source and Nix patches by basename.',
      'notices/ includes the Rust library report from the same upstream release.',
      'The HTML is stored as plain text. Review it offline without rendering it.',
      'The Cargo graph includes build dependencies and omits the Rust sysroot.',
      'An inventory does not establish linked code or approve distribution.',
    ].join('\n') + '\n',
  )
  return {
    ...checksums(target),
    crates: crates.length,
    library: report.library,
  }
}

if (import.meta.main) {
  const [, , layers, target, ...extra] = process.argv
  if (
    !layers ||
    !target ||
    !isAbsolute(layers) ||
    !isAbsolute(target) ||
    extra.length
  )
    throw Error(
      'Usage: node packaging/review-rust-sources.mjs ABSOLUTE_LAYER_KIT ABSOLUTE_NEW_DIRECTORY',
    )
  const path = execFileSync(
    'nix-build',
    [
      '--no-out-link',
      '--max-jobs',
      '1',
      '--cores',
      '1',
      'nix/review-rust-sources.nix',
    ],
    { cwd: repo, encoding: 'utf8' },
  ).trim()
  console.log(
    JSON.stringify(
      collect(JSON.parse(read(path)), realpathSync(layers), target),
      null,
      2,
    ),
  )
}
