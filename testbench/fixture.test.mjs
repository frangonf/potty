import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { createFixture, outputDirectory } from './fixture.mjs'

function workspace(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'potty-bench-test-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('prepares a fresh private synthetic vault without enabling plugins', (t) => {
  const root = workspace(t)
  const fixture = createFixture(root)
  assert.ok(fixture.directory.startsWith(join(root, '.potty-dev', 'run-')))
  assert.equal(fixture.vault, join(fixture.directory, 'vault'))
  assert.equal(statSync(fixture.directory).mode & 0o777, 0o700)
  assert.match(
    readFileSync(join(fixture.vault, 'Welcome.md'), 'utf8'),
    /Synthetic Potty test vault/,
  )
  assert.deepEqual(
    JSON.parse(
      readFileSync(join(fixture.vault, '.obsidian', 'community-plugins.json')),
    ),
    [],
  )
  assert.deepEqual(
    JSON.parse(readFileSync(join(fixture.vault, '.potty-fixture.json'))),
    {
      schemaVersion: 1,
      runId: fixture.runId,
    },
  )
  for (const name of [
    'home',
    'tmp',
    'config',
    'cache',
    'state',
    'data',
    'reports',
  ]) {
    assert.ok(statSync(join(fixture.directory, name)).isDirectory())
  }
})

test('refuses a symlinked output directory without writing to its target', (t) => {
  const root = workspace(t)
  const outside = workspace(t)
  symlinkSync(outside, join(root, '.potty-dev'))
  assert.throws(() => createFixture(root), /real directory/)
  assert.deepEqual(readdirSync(outside), [])
})

test('does not adopt an existing unmarked directory', (t) => {
  const root = workspace(t)
  mkdirSync(join(root, '.potty-dev'))
  assert.throws(() => createFixture(root), /ownership marker/)
  assert.deepEqual(readdirSync(join(root, '.potty-dev')), [])
})

test('refuses a workspace inside an existing Obsidian vault before creating output', (t) => {
  const parent = workspace(t)
  mkdirSync(join(parent, '.obsidian'))
  const root = join(parent, 'project')
  mkdirSync(root)
  assert.throws(() => createFixture(root), /inside an Obsidian vault/)
  assert.equal(existsSync(join(root, '.potty-dev')), false)
})

test('a second preparation neither reuses nor resets the first vault', (t) => {
  const root = workspace(t)
  const first = createFixture(root)
  writeFileSync(join(first.vault, 'Welcome.md'), 'keep this run for diagnosis')
  const second = createFixture(root)
  assert.notEqual(first.runId, second.runId)
  assert.equal(
    readFileSync(join(first.vault, 'Welcome.md'), 'utf8'),
    'keep this run for diagnosis',
  )
  assert.match(
    readFileSync(join(second.vault, 'Welcome.md'), 'utf8'),
    /Synthetic Potty test vault/,
  )
})

test('tools that claim the output folder first leave it usable for fixtures', async (t) => {
  const root = workspace(t)
  // Separate processes race for a new checkout, as parallel test files do.
  const claim =
    'import(' +
    JSON.stringify(new URL('./fixture.mjs', import.meta.url)) +
    ').then((m) => m.outputDirectory(process.argv[1]))'
  await Promise.all(
    Array.from({ length: 6 }, () =>
      promisify(execFile)(process.execPath, ['-e', claim, root]),
    ),
  )
  assert.deepEqual(readdirSync(root), ['.potty-dev'])
  assert.equal(outputDirectory(root), join(root, '.potty-dev'))
  assert.ok(createFixture(root).directory.startsWith(join(root, '.potty-dev')))
})
