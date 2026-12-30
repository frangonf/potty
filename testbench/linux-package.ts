// Rehearse only packages just built from the trusted clients.sh deploy.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { repo } from '../packaging/portable.mjs'
import { createFixture } from './fixture.mjs'
import { sha256, verifyTree } from './private-archives.ts'

const name = 'potty-platform-1.0.0-rc.1-linux-x64'
const executables = [
  'bin/potty',
  'lib/runtime/node',
  'lib/apps/cli/potty.mjs',
  'lib/apps/desktop/dist/potty-window',
]
const launcher = '../../opt/potty/bin/potty'

// Inspect the archived modes and ownership before extraction applies a umask.
export function checkMembers(list: string, prefix: string, owner: string) {
  for (const line of list.trimEnd().split('\n')) {
    const match = /^(\S+)\s+(\S+)\s+\d+\s+\S+\s+\S+\s+(.+)$/.exec(line)
    assert(match, 'Unexpected archive listing')
    const [, mode, ids, path] = match
    assert.equal(ids, owner, line)
    if (path === './usr/bin/potty -> ' + launcher && prefix === './opt/potty/')
      assert.equal(mode, 'lrwxrwxrwx', line)
    else if (path!.endsWith('/')) assert.equal(mode, 'drwxr-xr-x', line)
    else if (executables.some((file) => path === prefix + file))
      assert.equal(mode, '-rwxr-xr-x', line)
    else assert.equal(mode, '-rw-r--r--', line)
  }
}

function rehearse(bundle: string, mask: number) {
  const tmp = mkdtempSync('/tmp/pt-deb-')
  const out = join(tmp, 'package output')
  const previous = process.umask(mask)
  try {
    execFileSync('sh', ['packaging/linux.sh', bundle, out], {
      stdio: 'inherit',
    })
    assert.equal(lstatSync(out).mode & 0o777, 0o700)
    const tar = join(out, name + '.tar.gz')
    const deb = join(out, name + '.deb')
    const metadata = {
      tarSha256: sha256(tar),
      debSha256: sha256(deb),
      manifestSha256: sha256(join(out, name, 'SHA256SUMS')),
    }
    assert.equal(
      readFileSync(join(out, 'SHA256SUMS'), 'utf8'),
      metadata.tarSha256 +
        '  ' +
        name +
        '.tar.gz\n' +
        metadata.debSha256 +
        '  ' +
        name +
        '.deb\n',
    )
    checkMembers(
      execFileSync('tar', ['--numeric-owner', '-tvzf', tar], {
        encoding: 'utf8',
      }),
      name + '/',
      '0/0',
    )
    checkMembers(
      execFileSync('dpkg-deb', ['--contents', deb], { encoding: 'utf8' }),
      './opt/potty/',
      'root/root',
    )
    checkMembers(
      execFileSync('tar', ['--numeric-owner', '-tvf', '-'], {
        input: execFileSync('dpkg-deb', ['--ctrl-tarfile', deb]),
        encoding: 'utf8',
      }),
      '',
      '0/0',
    )
    const extracted = join(tmp, 'extracted')
    execFileSync('tar', ['--no-same-owner', '-xzf', tar, '-C', tmp])
    execFileSync('dpkg-deb', ['--extract', deb, extracted])
    const platform = join(extracted, 'opt/potty')
    const files = verifyTree(
      join(tmp, name),
      metadata.manifestSha256,
      executables,
    )
    assert.equal(
      verifyTree(platform, metadata.manifestSha256, executables),
      files,
    )
    const bin = join(extracted, 'usr/bin/potty')
    assert.equal(readlinkSync(bin), launcher)
    assert.equal(realpathSync(bin), join(platform, 'bin/potty'))
    assert.match(
      readFileSync(
        join(extracted, 'usr/share/applications/potty.desktop'),
        'utf8',
      ),
      /^Exec=\/opt\/potty\/bin\/potty desktop$/m,
    )
    execFileSync(
      process.execPath,
      ['testbench/platform-smoke.mjs', join(extracted, 'usr')],
      { stdio: 'inherit' },
    )
    return { files, ...metadata }
  } finally {
    process.umask(previous)
    rmSync(tmp, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  assert(
    process.platform === 'linux' && process.arch === 'x64',
    'Linux x64 only',
  )
  assert.equal(process.argv.length, 3, 'Use pnpm bench:artifacts --desktop')
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()
  const revision = git('rev-parse', 'HEAD')
  const clean = !git('status', '--porcelain')
  const bundle = process.argv[2]!
  const metadata = rehearse(bundle, 0o077)
  assert.deepEqual(
    rehearse(bundle, 0o022),
    metadata,
    'Linux packages differ across masks',
  )
  const { directory, runId } = createFixture(repo)
  const report = {
    revision,
    clean:
      clean &&
      !git('status', '--porcelain') &&
      git('rev-parse', 'HEAD') === revision,
    node: process.version,
    name,
    sourceDateEpoch: Number(process.env.SOURCE_DATE_EPOCH || 0),
    masks: ['0077', '0022'],
    ...metadata,
  }
  writeFileSync(
    join(directory, 'reports/linux-package.json'),
    JSON.stringify(report, null, 2) + '\n',
    { mode: 0o600, flag: 'wx' },
  )
  if (process.env.GITHUB_ACTIONS === 'true')
    console.log(JSON.stringify({ linuxPackage: report }))
  console.log('.potty-dev/' + runId + '/reports/linux-package.json')
}
