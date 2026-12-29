import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { repo } from '../packaging/portable.mjs'
import { checkMembers } from './linux-package.ts'

test('Linux archive modes distinguish data, executables, directories and the launcher link', () => {
  const check = (mode: string, path: string, ids = 'root/root') =>
    checkMembers(
      `${mode} ${ids}   1 1980-01-01 00:00 ${path}\n`,
      './opt/potty/',
      'root/root',
    )
  const cli = './opt/potty/bin/potty'
  const data = './opt/potty/LICENSE'
  check('-rwxr-xr-x', cli)
  check('-rw-r--r--', data)
  check('drwxr-xr-x', './usr/')
  check('lrwxrwxrwx', './usr/bin/potty -> ../../opt/potty/bin/potty')
  assert.throws(() => check('drwx------', './usr/'))
  assert.throws(() => check('-rwx------', cli))
  assert.throws(() => check('-rw-rw-r--', data))
  assert.throws(() => check('-rwxr-xr-x', data))
  assert.throws(() => check('-rw-r--r--', data, '1000/1000'))
  assert.throws(() => check('lrwxrwxrwx', './usr/bin/potty -> /bin/sh'))
})

test(
  'Linux packaging refuses existing output and output inside the deploy',
  {
    skip: process.platform !== 'linux' || process.arch !== 'x64',
  },
  (t) => {
    const tmp = mkdtempSync('/tmp/pt-output-')
    t.after(() => rmSync(tmp, { recursive: true, force: true }))
    const bundle = join(tmp, 'bundle')
    const existing = join(tmp, 'existing')
    mkdirSync(bundle)
    mkdirSync(existing)
    symlinkSync(bundle, join(tmp, 'alias'))
    const mode = lstatSync(existing).mode
    for (const out of [existing, join(tmp, 'alias', 'child')]) {
      const result = spawnSync(
        'sh',
        [join(repo, 'packaging/linux.sh'), bundle, out],
        {
          cwd: tmp,
          env: { PATH: process.env.PATH, LC_ALL: 'C' },
          encoding: 'utf8',
        },
      )
      assert.ok(result.status)
      assert.match(
        result.stderr,
        out === existing ? /File exists/ : /Bundle and output overlap/,
      )
    }
    assert.equal(lstatSync(existing).mode, mode)
    assert.deepEqual(readdirSync(existing), [])
    assert.deepEqual(readdirSync(bundle), [])
  },
)
