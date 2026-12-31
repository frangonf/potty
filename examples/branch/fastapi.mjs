import { copyFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { packageBranch } from '../../packaging/branch.mjs'
import { serveBranch } from '../../packaging/branch-server.mjs'
import { buildNotes } from './build.mjs'

const root = 'dist/branch-fastapi'
const base = process.env.POTTY_FASTAPI_BASE
const inventory = ['python-closure.txt', 'python-licenses.json']
if (
  !base ||
  !inventory.every((name) =>
    statSync(join(base, name), { throwIfNoEntry: false })?.isFile(),
  )
)
  throw Error(
    'Set POTTY_FASTAPI_BASE to the FastAPI image from nix/branch.nix.',
  )
if (
  process.argv.length > 3 ||
  (process.argv.length === 3 && process.argv[2] !== '--serve')
)
  throw Error('Use node examples/branch/fastapi.mjs [--serve]')

await packageBranch(await buildNotes('fastapi'), base, root)
for (const name of inventory) copyFileSync(join(base, name), join(root, name))

if (process.argv[2] === '--serve') {
  const lab = await serveBranch(root)
  console.log('Open ' + lab.host)
  process.once('SIGINT', lab.close)
  process.once('SIGTERM', lab.close)
}
