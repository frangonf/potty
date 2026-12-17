/** @import { Configuration } from './src/types.ts' */
const { lstatSync, realpathSync, readFileSync } = require('node:fs')
const { dirname, join } = require('node:path')

// Only the private host/worker channel selects this policy. Socket clients cannot.
/**
 * @param {string} vault
 * @param {string} runId
 * @param {Configuration} [options]
 */
function validateContext(
  vault,
  runId,
  { guarded = true, directory = dirname(vault) } = {},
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

/**
 * @param {any} environment
 * @returns {asserts environment is import('./src/types.ts').Environment}
 */
function validateEnvironment(environment) {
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
    typeof environment.HOME !== 'string' ||
    !environment.HOME.startsWith('/') ||
    Buffer.byteLength(JSON.stringify(environment)) > 192 * 1024
  )
    throw new Error('Invalid user environment')
}
/**
 * @param {string} vault
 * @param {string | undefined} folder
 */
function shellFolder(vault, folder) {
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
module.exports = { validateContext, validateEnvironment, shellFolder }
