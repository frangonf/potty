import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checksums } from '../packaging/portable.mjs'
import { sha256, verifyTree } from './private-archives.mjs'

test('private archive checks bind the manifest, exact file set and executable modes', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pt-tree-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'lib'))
  const binary = join(root, 'lib/node')
  writeFileSync(binary, 'synthetic runtime', { mode: 0o700 })
  writeFileSync(join(root, 'LICENSE'), 'fixture')
  const { checksums: manifest } = checksums(root)
  const expected = sha256(manifest)
  const verify = () => verifyTree(root, expected, ['lib/node'])
  assert.equal(verify(), 2)
  chmodSync(binary, 0o600)
  assert.throws(verify, /executable/)
  chmodSync(binary, 0o700)
  const extra = join(root, 'new')
  writeFileSync(extra, 'unlisted')
  assert.throws(verify, /unlisted/)
  rmSync(extra)
  writeFileSync(binary, 'tampered')
  assert.throws(verify, /content/)
  rmSync(binary)
  assert.throws(verify, /missing/)
  symlinkSync('../LICENSE', binary)
  assert.throws(verify, /regular/)
  writeFileSync(manifest, '')
  assert.throws(verify, /manifest/)
})

test('malformed lines and duplicate filenames cannot hide a missing archive entry', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'pt-tree-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const manifest = join(root, 'SHA256SUMS')
  const hash = 'f'.repeat(64)
  for (const name of [
    '',
    '../x',
    'x/../x',
    '/lib',
    './bin',
    'x//y',
    'SHA256SUMS',
    'a\nb',
  ]) {
    writeFileSync(manifest, hash + '  ' + name + '\n')
    assert.throws(() => verifyTree(root, sha256(manifest), []), /manifest/)
  }
  writeFileSync(manifest, (hash + '  lib/node\n').repeat(2))
  assert.throws(() => verifyTree(root, sha256(manifest), []), /manifest/)
})
