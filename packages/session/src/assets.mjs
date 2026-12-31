import {
  constants,
  copyFile,
  lstat,
  mkdir,
  rmdir,
  unlink,
} from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// The same module runs from src in a checkout and dist in a packed SDK.
const guest = fileURLToPath(new URL('../dist/guest', import.meta.url))
const names = [
  'worker.mjs',
  'ghostty.wasm',
  'unkernel.wasm',
  'ghostty-LICENSE',
  'ghostty-THIRD_PARTY_NOTICES.md',
  'unkernel-LICENSE',
  'unkernel-LICENSE-MIT',
  'unkernel-THIRD-PARTY.md',
  'hashes-LICENSE',
  'fflate-LICENSE',
  'SOURCES.txt',
]

export async function copyGuestAssets(destination) {
  const target = resolve(destination)
  // Check the whole fixed set before claiming a destination. Never follow
  // linked assets or recursively publish incidental files in the SDK.
  if (!(await lstat(guest)).isDirectory()) throw Error('Invalid guest assets')
  for (const name of names)
    if (!(await lstat(join(guest, name))).isFile())
      throw Error('Invalid guest asset: ' + name)

  await mkdir(target)
  const installed = []
  try {
    for (const name of names) {
      const file = join(target, name)
      await copyFile(join(guest, name), file, constants.COPYFILE_EXCL)
      installed.push(file)
    }
  } catch (error) {
    // Only undo our own successful copies. Leave other entries alone.
    for (const file of installed) await unlink(file).catch(() => {})
    await rmdir(target).catch(() => {})
    throw error
  }
}
