import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { test } from 'node:test'
import {
  matchClosure,
  noticeMember,
  noticeName,
  verifyImage,
} from '../packaging/review-sources.mjs'

const library = '/nix/store/' + '0'.repeat(32) + '-library-1.0'
const other = '/nix/store/' + '1'.repeat(32) + '-package'
const record = {
  name: 'library-1.0',
  licenses: ['MIT'],
  outputs: [library],
  sources: ['/nix/store/' + '2'.repeat(32) + '-source'],
}

test('Review sources require an exact source and license match for each shipped Nix output', () => {
  assert.equal(matchClosure(library + '\n', [record])[0].name, record.name)
  for (const entries of [
    [],
    [record, record],
    [{ ...record, outputs: [other] }],
    [{ ...record, sources: [] }],
    [{ ...record, licenses: [] }],
  ])
    assert.throws(() => matchClosure(library + '\n', entries))
  assert.throws(() => matchClosure(library + '\n' + other + '\n', [record]))
  assert.throws(() => matchClosure('/tmp/test\n', [record]))
})

test('Notice collection keeps upstream license names and drops unrelated files', () => {
  for (const name of [
    'LICENSE',
    'LICENSE.txt',
    'LICENSE-MIT',
    'COPYING.LESSER',
    'NOTICE.md',
    'copyright',
    'LICENCE',
    'COPYRIGHT.txt',
    'COPYING.RUNTIME',
    'COPYING3',
    'COPYING.LGPL-2.1-or-later',
    'LICENSE-MIT.txt',
  ])
    assert.equal(noticeName(name), true)
  for (const name of [
    'license.py',
    'copy',
    'LICENCE-bin.exe',
    'README',
    'exception_safety_testing_test.cc',
    'exception',
    'license-check.sh',
    'copying-phase.cc',
    'someLICENSE',
  ])
    assert.equal(noticeName(name), false)
})

test('Collect the glibc third-party notices and other standalone texts found in the pinned archives', () => {
  for (const name of [
    'LICENSES',
    'LICENCES.txt',
    'COPYINGv2',
    'COPYINGv3',
    'COPYRIGHTS',
    'NOTICES.md',
    'LEGAL',
    'LEGAL.md',
    'PATENTS',
    'UNLICENSE',
    'unicode-license.txt',
    'fmt.license.rst',
    'gnu_free_documentation_license.rst',
    'boostlicense.txt',
    'crtlicense.txt',
    'README.licensing',
  ])
    assert.equal(noticeName(name), true, name)
  for (const name of [
    'LICENSES.py',
    'COPYINGv3.c',
    'scripts/update-copyrights',
    'someLICENSE.txt',
    'nghttp2_submit_shutdown_notice.rst',
    'UserNoticeQualifierTest15EE.crt',
    'third-party-packages.md',
  ])
    assert.equal(noticeName(name), false, name)
})

test('Verify complete image identity before pairing a closure to its startup profile', () => {
  const bytes = Buffer.from('fixture')
  const profile = { sha256: hash('sha256', bytes), bytes: bytes.length }
  assert.deepEqual(verifyImage(bytes, profile), profile)
  assert.throws(() => verifyImage(Buffer.from('another'), profile))
  assert.throws(() => verifyImage(bytes, { ...profile, bytes: 1024 }))
})

test('Read scoped Node dependency notices without accepting archive controls or traversal', () => {
  for (const name of [
    'node-v26.15.1/deps/npm/node_modules/@npmcli/fs/lib/cp/LICENSE',
    'node-v26.15.1/deps/npm/node_modules/@tufjs/models/LICENSE.md',
    './source-registry-0/memchr-2.8.3/UNLICENSE',
    'glibc-2.44/LICENSES',
  ])
    assert.equal(noticeMember(name), true, name)
  for (const name of [
    'node_modules/@/a/LICENSE',
    'node_modules/@pkg/../LICENSE',
    'node_modules/@pkg/a/LICENSE/',
    'node_modules/@pkg/a/*.txt',
    'node_modules/@pkg/a/license.py',
    'bad@scope/LICENSE',
    '@archive/LICENSE',
    '-C/LICENSE',
    '/root/LICENSE',
    'a//LICENSE',
    'a\\b/LICENSE',
  ])
    assert.equal(noticeMember(name), false, name)
})
