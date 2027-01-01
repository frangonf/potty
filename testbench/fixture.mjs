import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'

// Every tool that writes to .potty-dev claims it here. A folder without the
// marker belongs to someone else.
export function outputDirectory(workspace = '.') {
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
  const marker = '.potty-testbench'
  if (!lstatSync(base, { throwIfNoEntry: false })) {
    // Publish the folder and its marker together. Test files run in parallel.
    const staged = mkdtempSync(base + '-')
    try {
      writeFileSync(join(staged, marker), 'potty-testbench-v1\n', {
        mode: 0o600,
      })
      renameSync(staged, base)
    } catch (error) {
      rmSync(staged, { recursive: true, force: true })
      if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error
    }
  }
  if (!lstatSync(base).isDirectory())
    throw new Error('Testbench output must be a real directory')
  const owner = join(base, marker)
  if (
    !lstatSync(owner, { throwIfNoEntry: false })?.isFile() ||
    readFileSync(owner, 'utf8') !== 'potty-testbench-v1\n'
  ) {
    throw new Error('Missing or invalid testbench ownership marker')
  }
  return base
}

export function createFixture(workspace) {
  const base = outputDirectory(workspace)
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
