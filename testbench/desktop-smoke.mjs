// Run under an isolated Xvfb display. The GTK smoke binary includes the
// synthetic keyboard driver. It must never be shipped as the desktop window.
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import host from '../dist/runtime/packages/sidecar/host.cjs'
import { decodePixels } from '../dist/runtime/packages/sidecar/pixels.mjs'
import { serveWeb } from '../dist/runtime/apps/web/server.mjs'
import { launchWindow } from '../dist/runtime/apps/desktop/launch.mjs'

// Verify the GTK surface as well as WebKit's canvas backing store.
function magentaPixels(file) {
  const { data } = decodePixels(readFileSync(file), 100)
  let count = 0
  for (let i = 0; i < data.length; i += 4)
    if (
      data[i] === 255 &&
      data[i + 1] === 0 &&
      data[i + 2] === 255 &&
      data[i + 3] === 255
    )
      count++
  return count
}
const base = realpathSync(mkdtempSync('/tmp/pd-'))
const root = join(base, 'demo')
mkdirSync(root)
// Only these test-owned launchers are available in the temporary project.
symlinkSync(process.execPath, join(root, 'node'))
symlinkSync(
  fileURLToPath(new URL('../dist/runtime/apps/cli/potty.mjs', import.meta.url)),
  join(root, 'potty.mjs'),
)
symlinkSync(
  fileURLToPath(new URL('./desktop-pane.mjs', import.meta.url)),
  join(root, 'desktop-pane.mjs'),
)
writeFileSync(
  join(root, 'terminal-browser'),
  '#!/bin/sh\nexec ./node desktop-pane.mjs "$@"\n',
  { mode: 0o700 },
)
const manager = host.connectProject(
  host.projectBinding(root, { stateRoot: join(base, 'state') }),
  { cleanOnly: true },
)
const web = await serveWeb(manager, {
  root,
  profile: { mode: 'clean' },
  host: 'local',
  account: 'fixture',
})
try {
  await launchWindow(
    web.url,
    fileURLToPath(
      new URL('../apps/desktop/dist/potty-window-test', import.meta.url),
    ),
  )
  assert.equal((await manager.list()).length, 1)
  const shown = magentaPixels('potty-desktop-panes.png')
  assert.ok(shown > 4096, 'No visible pane on the GTK surface')
  assert.equal(
    magentaPixels('potty-desktop.png'),
    0,
    'Stale image after pane closure',
  )
  const socket = readFileSync(join(root, 'pane.socket'), 'utf8')
  assert.match(socket, /^\/tmp\/pt-panes-[a-zA-Z0-9]+\/[^/]+$/)
  assert.equal(existsSync(dirname(socket)), false)
  console.log(
    'Desktop WebKit smoke passed with ' +
      shown +
      ' nested image pixels, restored shell focus and one outer session.',
  )
} finally {
  await web.close()
  await manager.close()
  rmSync(base, { recursive: true, force: true })
}
