// Collect the Nix layers added by nix/branch.nix. The separate guest
// source kit in sources.mjs still covers Unkernel, Linux and Alpine.
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { checksums, repo } from './portable.mjs'

const read = (file) => readFileSync(file, 'utf8')
const json = (file) => JSON.parse(read(join(repo, file)))
const store = /^\/nix\/store\/[a-z0-9]{32}-[A-Za-z0-9_.?+=-]+$/

export function matchClosure(text, packages) {
  const closures = text.trimEnd().split('\n')
  if (new Set(closures).size !== closures.length)
    throw Error('Repeated store path')
  return closures.map((output) => {
    const candidates = packages.filter((pkg) => pkg.outputs.includes(output))
    const pkg = candidates[0]
    if (
      !store.test(output) ||
      candidates.length !== 1 ||
      !pkg.sources.length ||
      !pkg.licenses.length
    )
      throw Error('Unmatched guest output ' + output)
    return { output, name: pkg.name, licenses: pkg.licenses }
  })
}

export function noticeName(name) {
  // glibc's third-party notices are in LICENSES, separate from COPYINGv2
  // and COPYINGv3. Other pinned archives put the component name first.
  if (
    /^(?:legal|patents|unlicense)(?:\.(?:txt|md|rst))?$/i.test(name) ||
    /^(?:[a-z0-9_.-]+[._-]|boost|crt)licen[cs]e\.(?:txt|md|rst)$/i.test(name) ||
    /^readme\.licensing$/i.test(name)
  )
    return true
  return (
    /^(?:licen[cs]es?|copying(?:v?[23])?|copyrights?|notices?)(?:[-._][a-z0-9_.-]+)?$/i.test(
      name,
    ) &&
    !/\.(?:py|exe|c|h|cc|cpp|sh|js|rs|go|ts|png|pdf|in|html|java|pm)$/i.test(
      name,
    )
  )
}

// Node's source tarball contains scoped npm dependencies. Allow @ only
// in that position, and keep each member a literal relative tar operand.
export function noticeMember(name) {
  if (name.startsWith('-') || !noticeName(basename(name))) return false
  return name
    .split('/')
    .every(
      (part, i, parts) =>
        part !== '..' &&
        (/^[a-zA-Z0-9_.+ -]+$/.test(part) ||
          (parts[i - 1] === 'node_modules' &&
            /^@[a-z0-9][a-z0-9_.-]*$/.test(part))),
    )
}

export function verifyImage(bytes, expected) {
  const sha256 = hash('sha256', bytes)
  if (sha256 !== expected.sha256 || bytes.length !== expected.bytes)
    throw Error('Guest image does not match the pinned startup profile')
  return { sha256, bytes: bytes.length }
}

function inventory({ source, node, fastapi, packages }) {
  const locked = json('devenv.lock').nodes.nixpkgs.locked
  if (
    source.narHash !== locked.narHash ||
    source.rev !== locked.rev ||
    source.url !== locked.url
  )
    throw Error('Guest source pins do not match devenv.lock')
  function image(directory, profile, closure) {
    const bytes = readFileSync(join(directory, 'base.erofs'))
    const expected = json('packaging/' + profile + '-profile.json')
    const verified = verifyImage(bytes, expected)
    const paths = matchClosure(
      read(join(directory, closure + '-closure.txt')),
      packages,
    )
    return { ...verified, paths }
  }
  return {
    node: image(node, 'branch', 'node'),
    fastapi: image(fastapi, 'branch-fastapi', 'python'),
  }
}

// List and copy notice text to stdout only. Do not extract an archive into a
// checkout or execute its build scripts. Inputs come exclusively from Nix.
function notices(archive, file, out) {
  const run = (args) =>
    execFileSync(archive, args, {
      maxBuffer: 64 * 1024 * 1024,
      timeout: 180_000,
    })
  const names = run(['-tf', file]).toString().split('\n').filter(noticeMember)
  if (!names.length) return []
  const text = run(['-xOf', file, '--', ...names])
  if (!text.length) return []
  writeFileSync(out, text)
  return names
}

function collect(target, index, images) {
  if (!isAbsolute(target)) throw Error('Use an absolute, new output directory')
  mkdirSync(target, { mode: 0o700 })
  for (const name of ['inputs', 'notices', 'nix']) mkdirSync(join(target, name))
  for (const name of [
    'nix/branch.nix',
    'nix/review-sources.nix',
    'devenv.lock',
    'LICENSE',
  ])
    copyFileSync(join(repo, name), join(target, name))
  const { archive, recipes, packages } = index
  function save(input, withNotices = true) {
    if (!store.test(input)) throw Error('Expected Nix input')
    const info = lstatSync(input)
    const directory = info.isDirectory()
    if (!directory && !info.isFile()) throw Error('Expected regular input')
    const name =
      basename(input).replaceAll('?', '_') + (directory ? '.tar.gz' : '')
    const file = join(target, 'inputs', name)
    // Omit the collection time only on archives we create. Keep original
    // upstream files and the Nix tree's own member times unchanged.
    if (directory)
      execFileSync(
        archive,
        ['--options', 'gzip:!timestamp', '-czf', file, '-C', input, '.'],
        { timeout: 300_000 },
      )
    else copyFileSync(input, file)
    const item = { input, file: 'inputs/' + name }
    if (withNotices && /\.(?:tar\.(?:bz2|xz|gz)|tgz|zip)$/.test(name)) {
      const noticeFile = 'notices/' + name + '.txt'
      const entries = notices(archive, file, join(target, noticeFile))
      if (entries.length) Object.assign(item, { noticeFile, entries })
    }
    return item
  }
  const recipe = save(recipes, false)
  copyFileSync(join(recipes, 'COPYING'), join(target, 'notices/nixpkgs.txt'))
  const records = new Map()
  const pending = []
  for (const pkg of packages) {
    let found = false
    for (const input of [...pkg.sources, ...(pkg.noticeInputs ?? [])]) {
      if (input.startsWith(recipes + '/')) {
        if (!lstatSync(input).isFile()) throw Error('Missing local patch')
        continue
      }
      if (!records.has(input)) records.set(input, save(input))
      found ||= !!records.get(input).noticeFile
    }
    if (!found && pkg.name !== 'potty-python') pending.push(pkg.name)
  }
  const report = {
    source: index.source,
    images,
    recipe,
    packages,
    inputs: [...records.values()],
    pending,
  }
  writeFileSync(
    join(target, 'inventory.json'),
    JSON.stringify(report, null, 2) + '\n',
  )
  writeFileSync(
    join(target, 'README.txt'),
    [
      'Potty ARM64 review runtime source inventory',
      '',
      'Look up each image output in inventory.json, then match the package name',
      'and input path. Open local patches under the recorded nixpkgs recipe tree.',
      'The recipe and other source directories are tar.gz archives. Regular files',
      'keep their original bytes. Notices are grouped by source input.',
      'See LICENSE and nix/branch.nix for the launcher and Python module tree.',
      'Run nix-build nix/branch.nix with the default or --argstr backend fastapi.',
      'Collect the Unkernel, Linux and Alpine kit separately with pnpm package:sources.',
      '',
      'Keep private pending review. Automated collection does not approve distribution.',
      'Review zipp attribution. Its supplemental PyPI license has a placeholder holder.',
      'No matching standalone license file found for ' +
        (pending.join(', ') || 'none') +
        '.',
    ].join('\n') + '\n',
  )
  return { ...checksums(target), pending }
}

if (import.meta.main) {
  const [, , target, ...extra] = process.argv
  if (extra.length || !target || (target !== '--index' && !isAbsolute(target)))
    throw Error(
      'Usage: node packaging/review-sources.mjs --index | ABSOLUTE_NEW_DIRECTORY',
    )
  const listing = target === '--index'
  const path = execFileSync(
    'nix-build',
    [
      '--no-out-link',
      'nix/review-sources.nix',
      '-A',
      listing ? 'index' : 'sources',
    ],
    { cwd: repo, encoding: 'utf8' },
  ).trim()
  const index = JSON.parse(read(path))
  const images = inventory(index)
  console.log(
    JSON.stringify(listing ? images : collect(target, index, images), null, 2),
  )
}
