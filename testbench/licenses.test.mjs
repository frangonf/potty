import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unreviewed } from '../packaging/licenses.mjs'
import { goNotices, rejectCopyleftImports } from '../packaging/go-notices.mjs'
import { pins, recipeInputs, recipes } from '../packaging/sources.mjs'
import {
  parseInstalled,
  readInventory,
  renderInventory,
} from '../packaging/alpine-inventory.mjs'

const entry = (name) => ({ name, versions: ['1.0.0'] })
test('permissive licenses pass and copyleft needs a per-package review', () => {
  assert.deepEqual(
    unreviewed({
      MIT: [entry('a')],
      'MIT AND GPL-2.0-only': [entry('unkernel')],
    }),
    [],
  )
  assert.deepEqual(
    unreviewed({
      'MIT AND GPL-2.0-only': [entry('other')],
      'AGPL-3.0': [entry('unkernel')],
      Unknown: [entry('constructor')],
    }),
    [
      'other@1.0.0: MIT AND GPL-2.0-only',
      'unkernel@1.0.0: AGPL-3.0',
      'constructor@1.0.0: Unknown',
    ],
  )
})

test('the Alpine inventory and source pins match the bundled guest', () => {
  const { packages } = readInventory()
  assert.ok(packages.some((p) => p.name === 'busybox'))
  assert.match(renderInventory({ sha256: 'x', packages }), /GPL-2\.0-only/)
  const { devDependencies } = JSON.parse(
    readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
  )
  assert.equal(devDependencies.unkernel, pins.unkernel.version)
  // Both BusyBox builds need their own recipe.
  const busybox = recipes(packages).filter((r) => r.origin === 'busybox')
  assert.equal(busybox.length, 2)
  assert.throws(() => recipes([{ origin: '../x', commit: 'a'.repeat(40) }]))
})
test('apk records without a license or source commit are refused', () => {
  const commit = 'a'.repeat(40)
  const record = `C:Q1x\nP:demo\nV:1-r0\nL:MIT\no:demo\nc:${commit}\nF:usr\nR:demo\n\n`
  assert.deepEqual(parseInstalled(record), [
    { name: 'demo', version: '1-r0', license: 'MIT', origin: 'demo', commit },
  ])
  assert.throws(() => parseInstalled(record.replace('L:MIT\n', '')), /license/)
})
test('recipe inputs accept checksummed plain names only', () => {
  const sum = 'b'.repeat(128)
  assert.deepEqual(
    recipeInputs(`pkgname=x\nsha512sums="\n${sum}  x-1.tar.gz\n"\n`),
    [{ sha512: sum, file: 'x-1.tar.gz' }],
  )
  assert.equal(
    recipeInputs(`sha512sums="${sum}  dev@test-1.rsa.pub"`)[0].file,
    'dev@test-1.rsa.pub',
  )
  assert.deepEqual(recipeInputs('pkgname=x\n'), [])
  assert.throws(() => recipeInputs(`sha512sums="${sum}  ../x"`))
})
test('Go notices refuse missing, GNU and unreviewed MPL licenses', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'potty-notices-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = 'example.test/mod'
  const module = [{ path, version: 'v1.0.0', dir }]
  assert.throws(() => goNotices(module), /not found/)
  const license = join(dir, 'LICENSE')
  for (const text of [
    'GNU AFFERO GENERAL PUBLIC LICENSE',
    'Mozilla Public License Version 2.0, or GNU General Public License',
  ]) {
    writeFileSync(license, text)
    assert.throws(() => goNotices(module), /Review/)
  }
  const reviewed = { ...module[0], path: 'github.com/hashicorp/errwrap' }
  assert.match(
    goNotices([reviewed]),
    /MPL-2\.0\nSource: https:\/\/proxy\.golang\.org\//,
  )
  writeFileSync(license, 'Permission is hereby granted, free of charge, to A')
  assert.match(
    goNotices(module),
    /License: MIT[^]*granted, free of charge, to A/,
  )
  assert.throws(() =>
    rejectCopyleftImports(['github.com/netbirdio/netbird/relay/server']),
  )
  rejectCopyleftImports(['github.com/netbirdio/netbird/shared/relay/client'])
})
