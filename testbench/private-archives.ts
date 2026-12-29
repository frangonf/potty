// Maintainer rehearsal. Package only the trusted deployment supplied by
// clients.sh. There is deliberately no command to extract arbitrary archives.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { packageSdk } from '../packaging/sdk.mjs'
import { packagePlatform } from '../packaging/platform.mjs'
import { repo } from '../packaging/portable.mjs'
import { createFixture } from './fixture.mjs'

export function sha256(file: string) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

export function verifyTree(
  root: string,
  expected: string,
  executables: string[],
) {
  const manifest = join(root, 'SHA256SUMS')
  assert(
    lstatSync(manifest).isFile() && sha256(manifest) === expected,
    'Wrong manifest',
  )
  const entries = new Map<string, string>()
  for (const line of readFileSync(manifest, 'utf8').trimEnd().split('\n')) {
    const match = /^([a-f0-9]{64})  (.+)$/.exec(line)
    assert(match, 'Invalid manifest line')
    const hash = match[1]!,
      name = match[2]!
    assert(
      name !== 'SHA256SUMS' &&
        !entries.has(name) &&
        name.split('/').every((part) => part && part !== '.' && part !== '..'),
      'Invalid manifest path',
    )
    entries.set(name, hash)
  }
  const count = entries.size
  for (const entry of readdirSync(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isDirectory()) continue
    assert(entry.isFile(), 'Expected regular files')
    const path = join(entry.parentPath, entry.name)
    if (path === manifest) continue
    const name = relative(root, path)
    assert(entries.has(name), 'Found unlisted file')
    assert(sha256(path) === entries.get(name), 'File content mismatch')
    entries.delete(name)
  }
  assert(!entries.size, 'Archive is missing files')
  for (const name of executables) {
    const path = join(root, name)
    assert(lstatSync(path).mode & 0o100, 'Expected executable')
    accessSync(path, constants.X_OK)
  }
  return count
}

function archive(
  directory: string,
  name: string,
  build: (root: string) => { files: number; checksums: string },
  executables: string[],
) {
  const output = join(directory, name + '.tar.gz')
  let metadata:
    { files: number; manifestSha256: string; archiveSha256: string } | undefined
  for (const mask of [0o022, 0o077]) {
    const previous = process.umask(mask)
    const source = join(directory, 'build-' + name)
    const tar = mask === 0o077 ? output : output + '.check'
    try {
      const { files, checksums } = build(source)
      const manifestSha256 = sha256(checksums)
      assert.equal(verifyTree(source, manifestSha256, executables), files)
      // Normalize metadata inside private Linux diagnostic archives. Keep
      // owner-execute only for files already marked executable by the build.
      execFileSync('tar', [
        '--sort=name',
        '--mtime=@0',
        '--owner=0',
        '--group=0',
        '--numeric-owner',
        '--mode=u=rwX,go=',
        '-czf',
        tar,
        '-C',
        source,
        '.',
      ])
      const result = { files, manifestSha256, archiveSha256: sha256(tar) }
      if (metadata)
        assert.deepEqual(
          result,
          metadata,
          'Archive differs across builder masks',
        )
      else metadata = result
    } finally {
      process.umask(previous)
    }
    rmSync(source, { recursive: true })
    if (tar !== output) rmSync(tar)
  }
  assert(metadata && sha256(output) === metadata.archiveSha256)
  const extracted = join(directory, 'relocated ' + name)
  mkdirSync(extracted, { mode: 0o700 })
  execFileSync('tar', [
    '--no-same-owner',
    '--no-same-permissions',
    '-xzf',
    output,
    '-C',
    extracted,
  ])
  assert.equal(
    verifyTree(extracted, metadata.manifestSha256, executables),
    metadata.files,
  )
  return { metadata, extracted }
}

async function main() {
  assert(
    process.platform === 'linux' && process.arch === 'x64',
    'Linux x64 rehearsal only',
  )
  const temporary = process.argv[3] === '--temporary'
  assert(
    process.argv.length === (temporary ? 4 : 3),
    'Use pnpm bench:artifacts',
  )
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
  const revision = git('rev-parse', 'HEAD')
  const unchanged = () =>
    !git('status', '--porcelain') && git('rev-parse', 'HEAD') === revision
  const startedClean = unchanged()
  const { runId, directory } = createFixture(
    temporary ? dirname(process.argv[2]!) : repo,
  )
  const platform = archive(
    directory,
    'cli-web',
    (out) => packagePlatform(process.argv[2], out, { desktop: false }),
    ['bin/potty', 'lib/runtime/node'],
  )
  const sdk = archive(directory, 'browser-sdk', packageSdk, [])
  const { exercise } = await import('./private-consumer.ts')
  const { version, chromium } = await exercise(
    platform.extracted,
    sdk.extracted,
  )
  const metadata = JSON.parse(
    readFileSync(join(sdk.extracted, 'package.json'), 'utf8'),
  )
  assert(
    metadata.version === version && metadata.private === true,
    'SDK version or private flag changed',
  )
  const evidence = {
    revision,
    version,
    chromium,
    clean: startedClean && unchanged(),
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    masks: ['0022', '0077'],
    cliWeb: platform.metadata,
    sdk: sdk.metadata,
  }
  writeFileSync(
    join(directory, 'reports/artifacts.json'),
    JSON.stringify(evidence, null, 2) + '\n',
    { mode: 0o600, flag: 'wx' },
  )
  if (process.env.GITHUB_ACTIONS === 'true')
    console.log(JSON.stringify({ privateArchives: evidence }))
  if (temporary)
    console.log(
      'Reproducible private CLI/web and SDK archives passed under 0022 and 0077',
    )
  else console.log('.potty-dev/' + runId + '/reports/artifacts.json')
}
if (import.meta.main) await main()
