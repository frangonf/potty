import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'

export function createFixture(workspace) {
  const root = realpathSync(workspace)
  // Check names only; never read a user's vault or configuration.
  for (let ancestor = root; ; ancestor = dirname(ancestor)) {
    if (lstatSync(join(ancestor, '.obsidian'), { throwIfNoEntry: false })) {
      throw new Error(
        'Refusing to create testbench output inside an Obsidian vault',
      )
    }
    if (dirname(ancestor) === ancestor) break
  }
  const base = join(root, '.potty-dev')
  const marker = join(base, '.potty-testbench')
  let created = false
  try {
    mkdirSync(base, { mode: 0o700 })
    created = true
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  if (!lstatSync(base).isDirectory())
    throw new Error('Testbench output must be a real directory')
  if (created)
    writeFileSync(marker, 'potty-testbench-v1\n', { flag: 'wx', mode: 0o600 })
  if (
    !lstatSync(marker, { throwIfNoEntry: false })?.isFile() ||
    readFileSync(marker, 'utf8') !== 'potty-testbench-v1\n'
  ) {
    throw new Error('Missing or invalid testbench ownership marker')
  }
  const directory = mkdtempSync(join(base, 'run-'))
  const runId = basename(directory)
  const vault = join(directory, 'vault')
  for (const name of [
    'vault',
    'home',
    'tmp',
    'config',
    'cache',
    'state',
    'data',
    'reports',
  ]) {
    mkdirSync(join(directory, name), { mode: 0o700 })
  }
  mkdirSync(join(vault, '.obsidian'), { mode: 0o700 })
  writeFileSync(
    join(vault, 'Welcome.md'),
    readFileSync(new URL('./fixtures/Welcome.md', import.meta.url)),
    { mode: 0o600 },
  )
  writeFileSync(join(vault, '.obsidian', 'community-plugins.json'), '[]\n', {
    mode: 0o600,
  })
  writeFileSync(
    join(vault, '.potty-fixture.json'),
    JSON.stringify({ schemaVersion: 1, runId }) + '\n',
    { mode: 0o600 },
  )
  return { directory, vault, runId }
}
