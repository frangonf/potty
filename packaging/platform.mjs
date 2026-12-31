import {
  constants,
  accessSync,
  cpSync,
  mkdirSync,
  lstatSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { join, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { checksums, prepare, repo, runtime } from './portable.mjs'
import { coreFiles } from './layout.mjs'
// Optional WebSocket support for the platform CLI only. The CommonJS entry
// uses Node's built-ins and its own JS helpers. No transitive dependency,
// native add-on or symlink from a development installation may ship.
function packageWebSocket(target) {
  const dir = dirname(createRequire(import.meta.url).resolve('ws/package.json'))
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const pin = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))
    .devDependencies.ws
  if (pkg.name !== 'ws' || pkg.version !== pin || pkg.license !== 'MIT')
    throw Error('Unexpected ws package')
  if (!lstatSync(join(dir, 'lib')).isDirectory())
    throw Error('Expected ws library directory')
  const core = readdirSync(join(dir, 'lib')).map((name) => {
    if (!/^[a-z-]+\.js$/.test(name)) throw Error('Unexpected ws module')
    return join('lib', name)
  })
  const dest = join(target, 'lib/node_modules/ws')
  mkdirSync(join(dest, 'lib'), { recursive: true })
  for (const name of ['LICENSE', 'package.json', 'index.js', ...core]) {
    const source = join(dir, name)
    if (!lstatSync(source).isFile()) throw Error('Expected regular ws file')
    cpSync(source, join(dest, name))
  }
}

export function packagePlatform(
  bundle,
  output,
  { wasm, desktop = process.platform === 'linux' } = {},
) {
  const window = 'apps/desktop/dist/potty-window'
  if (desktop) accessSync(join(repo, window), constants.X_OK)
  const target = prepare(bundle, output, { wasm })
  packageWebSocket(target)
  const files = [
    ...coreFiles,
    'apps/desktop/launch.mjs',
    ...(desktop ? [window] : []),
    'packages/protocol/files.mjs',
    'packages/network/connect-wire.mjs',
    'apps/cli/connect.mjs',
    'apps/cli/connect-ws.mjs',
    'apps/cli/review.mjs',
    'packages/session/node/review.mjs',
    'packages/protocol/review.mjs',
    'packages/protocol/bundle.mjs',
    ...[
      'potty.mjs',
      'tty.mjs',
      'panes.mjs',
      'pane-images.mjs',
      'replay.mjs',
      'targets.mjs',
    ].map((file) => 'apps/cli/' + file),
    ...[
      'index.html',
      'app.css',
      'server.mjs',
      'app.mjs',
      'client.mjs',
      'frames.mjs',
      'element.mjs',
    ].map((file) => 'apps/web/' + file),
  ]
  for (const name of files) {
    const dest = join(target, 'lib', name)
    mkdirSync(dirname(dest), { recursive: true })
    cpSync(join(name === window ? repo : runtime, name), dest)
  }
  mkdirSync(join(target, 'bin'))
  writeFileSync(
    join(target, 'bin/potty'),
    '#!/bin/sh\nset -eu\nself="$(readlink -f "$0")"\nbase="$(dirname "$(dirname "$self")")/lib"\nexec "$base/runtime/node" "$base/apps/cli/potty.mjs" "$@"\n',
    { mode: 0o755 },
  )
  for (const name of ['LICENSE', 'THIRD_PARTY.md'])
    cpSync(join(repo, name), join(target, name))
  cpSync(join(repo, 'packaging/INSTALL.md'), join(target, 'INSTALL.md'))
  return { target, ...checksums(target) }
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  if (process.argv.length !== 4)
    throw new Error(
      'Usage: package:platform TRUSTED_BUNDLE ABSOLUTE_NEW_OUTPUT',
    )
  console.log(
    JSON.stringify(
      packagePlatform(process.argv[2], process.argv[3], {
        wasm: process.env.POTTY_VT_WASM,
      }),
    ),
  )
}
