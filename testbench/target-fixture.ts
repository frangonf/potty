// The only remote target in the tests is a second local CLI with independent state.
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const cli = fileURLToPath(
  new URL('../dist/runtime/apps/cli/potty.mjs', import.meta.url),
)

const adapter = new URL('./target-peer-fixture.ts', import.meta.url).href
export const destination = 'guest@example.invalid'

export function targetFixture(cwd: string, bundle: string) {
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: cwd,
    XDG_STATE_HOME: join(cwd, 'state'),
    TMPDIR: cwd,
  }
  const state = join(env.XDG_STATE_HOME, 'potty', 'targets.sqlite')

  const file = join(cwd, 'sort.json')
  writeFileSync(file, bundle, { flag: 'wx', mode: 0o600 })
  const trace = join(cwd, 'starts')
  const command = (args: string[]) => [
    '--import',
    adapter,
    cli,
    'target',
    ...args,
  ]
  const run = (
    args: string[],
    stdin = '',
    overrides: Record<string, string> = {},
  ) =>
    spawnSync(process.execPath, command(args), {
      env: { ...env, ...overrides },
      cwd,
      input: stdin,
      encoding: 'utf8',
      timeout: 12000,
    })
  const ok = (args: string[], stdin = '') => {
    const r = run(args, stdin)
    assert.equal(r.status, 0, r.stderr)
    return JSON.parse(r.stdout)
  }
  return {
    state,
    peerState: join(cwd, 'peer', 'potty', 'targets.sqlite'),
    file,
    bundle,
    starts: () =>
      existsSync(trace)
        ? readFileSync(trace, 'utf8').trimEnd().split('\n')
        : [],
    save: (name: string, value: unknown) => {
      const path = join(cwd, name + '.json')
      writeFileSync(path, JSON.stringify(value) + '\n', { mode: 0o600 })
      return path
    },
    run,
    submit: (args: string[]) =>
      promisify(execFile)(process.execPath, command(args), {
        env,
        cwd,
        timeout: 12000,
        encoding: 'utf8',
      }),
    ok,
  }
}
