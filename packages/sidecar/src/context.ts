import type { Configuration, Shell } from './types.ts'

import { lstatSync, realpathSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

// Only the private host/worker channel selects this policy. Socket clients cannot.

function validateContext(
  vault: string,
  runId: string,
  { guarded = true, directory = dirname(vault) }: Configuration = {},
) {
  if (typeof guarded !== 'boolean') throw new Error('Invalid launch policy')
  if (realpathSync(vault) !== vault || realpathSync(directory) !== directory)
    throw new Error('Wrong vault or state path')
  if (!lstatSync(vault).isDirectory()) throw new Error('Invalid vault')
  if (guarded) {
    if (directory !== dirname(vault)) throw new Error('Wrong fixture directory')
    const marker = join(vault, '.potty-fixture.json')
    if (!lstatSync(marker).isFile()) throw new Error('Invalid fixture marker')
    const fixture = JSON.parse(readFileSync(marker, 'utf8'))
    if (
      fixture.schemaVersion !== 1 ||
      fixture.runId !== runId ||
      typeof runId !== 'string'
    )
      throw new Error('Wrong fixture identity')
  }
  for (const path of [
    directory,
    ...['home', 'tmp', 'config', 'cache', 'state', 'data'].map((name) =>
      join(directory, name),
    ),
  ]) {
    const stat = lstatSync(path)
    if (
      realpathSync(path) !== path ||
      !stat.isDirectory() ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o777) !== 0o700
    )
      throw new Error('Unsafe environment path')
  }
  return { guarded, directory }
}

function validateEnvironment(
  environment: unknown,
): asserts environment is import('./types.ts').Environment {
  if (
    !environment ||
    typeof environment !== 'object' ||
    Array.isArray(environment) ||
    Object.entries(environment).some(
      ([key, value]) =>
        !key ||
        key.includes('=') ||
        key.includes('\0') ||
        typeof value !== 'string' ||
        value.includes('\0'),
    ) ||
    !('HOME' in environment) ||
    typeof environment.HOME !== 'string' ||
    !environment.HOME.startsWith('/') ||
    Buffer.byteLength(JSON.stringify(environment)) > 192 * 1024
  )
    throw new Error('Invalid user environment')
}

function shellFolder(vault: string, folder: string | undefined) {
  if (folder === undefined) return vault
  const path = join(vault, folder)
  if (
    !path.startsWith(vault + '/') ||
    realpathSync(path) !== path ||
    !lstatSync(path).isDirectory()
  )
    throw new Error('Unsafe shell folder')
  return path
}
function isShell(value: unknown): value is Shell {
  return (
    typeof value === 'object' &&
    value !== null &&
    'mode' in value &&
    (value.mode === 'clean' || value.mode === 'user') &&
    'executable' in value &&
    typeof value.executable === 'string' &&
    'source' in value &&
    typeof value.source === 'string'
  )
}
const context: {
  isShell: typeof isShell
  validateContext: typeof validateContext
  validateEnvironment: typeof validateEnvironment
  shellFolder: typeof shellFolder
} = { isShell, validateContext, validateEnvironment, shellFolder }
export default context
