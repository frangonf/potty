// Run under an isolated Xvfb display. The GTK smoke binary includes the
// synthetic keyboard driver. It must never be shipped as the desktop window.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import host from '../dist/runtime/packages/sidecar/host.cjs'
import { serveWeb } from '../dist/runtime/apps/web/server.mjs'
import { launchWindow } from '../dist/runtime/apps/desktop/launch.mjs'
const base = realpathSync(mkdtempSync('/tmp/pd-'))
const root = join(base, 'demo')
mkdirSync(root)
const manager = host.connectProject(
  host.projectBinding(root, { stateRoot: join(base, 'state') }),
  { cleanOnly: true },
)
const web = await serveWeb(manager, { root, profile: { mode: 'clean' } })
try {
  await launchWindow(
    web.url,
    fileURLToPath(
      new URL('../apps/desktop/dist/potty-window-test', import.meta.url),
    ),
  )
  assert.equal((await manager.list()).length, 1)
  console.log('Desktop WebKit smoke passed with a real clean shell.')
} finally {
  await web.close()
  await manager.close()
  rmSync(base, { recursive: true, force: true })
}
