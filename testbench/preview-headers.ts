// The consumer uses only the Node asset entry from a real archive.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve, sep } from 'node:path'

// TMPDIR may be inside the monorepo. Keep dependency resolution independent.
const root = realpathSync(mkdtempSync('/tmp/potty-preview-headers-'))
const env = {
  HOME: root,
  TMPDIR: root,
  LANG: 'C.UTF-8',
  PATH: process.env.PATH,
  npm_config_offline: 'true',
}
const options = { cwd: root, env }
try {
  assert.ok(!root.startsWith(realpathSync('.') + sep))
  execFileSync(
    'pnpm',
    ['--filter', '@potty/session', 'pack', '--pack-destination', root],
    { env },
  )
  const archive = readdirSync(root).find((item) => item.endsWith('.tgz'))
  assert.ok(archive)
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'display-configuration',
      private: true,
      type: 'module',
      dependencies: { '@potty/session': 'file:./' + archive },
    }),
  )
  execFileSync(
    'pnpm',
    ['install', '--offline', '--ignore-scripts', '--no-frozen-lockfile'],
    options,
  )
  const hostOrigin = 'https://workspace.example.org:8443'
  writeFileSync(
    join(root, 'install.mts'),
    `
    import { copyPreviewAssets, previewHeaders } from '@potty/session/assets'
    const settings = {hostOrigin:${JSON.stringify(hostOrigin)}}
    const headers: Readonly<Record<string, string>> = previewHeaders(settings)
    await copyPreviewAssets('display',settings)
    console.log(JSON.stringify(headers))
  `,
  )
  execFileSync(
    resolve('node_modules/.bin/tsc'),
    [
      '--strict',
      '--target',
      'es2024',
      '--module',
      'nodenext',
      '--noEmit',
      'install.mts',
    ],
    { ...options, stdio: 'inherit' },
  )
  const result = execFileSync(process.execPath, ['install.mts'], options)
  const policy = JSON.parse(result.toString())
  assert.ok(
    policy['Content-Security-Policy'].endsWith('frame-ancestors ' + hostOrigin),
  )
  assert.equal(policy['X-Content-Type-Options'], 'nosniff')
  const display = join(root, 'display')
  assert.deepEqual(readdirSync(display, { recursive: true }).sort(), [
    '__potty',
    '__potty/entry.js',
    '__potty/index.html',
    '__potty/shell.js',
    '__potty/ws.js',
    'potty-sw.js',
  ])
  for (const script of ['__potty/shell.js', 'potty-sw.js']) {
    const source = readFileSync(join(display, script), 'utf8')
    assert.ok(source.includes(JSON.stringify(hostOrigin)))
    assert.ok(!source.includes('https://owner.invalid'))
  }
  console.log(
    'Packed Node entry installed exactly five display files and matching embedding headers',
  )
} finally {
  rmSync(root, { recursive: true, force: true })
}
