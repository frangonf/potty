import { spawnSync } from 'node:child_process'
import { readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { release } from 'node:os'
import { join } from 'node:path'
import { createFixture } from './fixture.mjs'

export function runBench(workspace, { timeoutMs = 60_000 } = {}) {
  if (process.platform === 'win32')
    throw new Error('The native testbench requires Unix')
  const root = realpathSync(workspace)
  const probes = join(root, 'packages/sidecar/probes')
  const tests = readdirSync(probes)
    .filter((name) => name.endsWith('.test.mjs') || name.endsWith('.test.ts'))
    .sort()
    .map((name) => join(probes, name))
  if (tests.length === 0)
    throw new Error('No probe tests found; refusing an empty run')
  const fixture = createFixture(root)
  const reports = join(fixture.directory, 'reports')
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: join(fixture.directory, 'home'),
    TMPDIR: join(fixture.directory, 'tmp'),
    XDG_CONFIG_HOME: join(fixture.directory, 'config'),
    XDG_CACHE_HOME: join(fixture.directory, 'cache'),
    XDG_STATE_HOME: join(fixture.directory, 'state'),
    XDG_DATA_HOME: join(fixture.directory, 'data'),
    LANG: 'en_US.UTF-8',
    TERM: 'xterm-256color',
  }
  const startedAt = new Date().toISOString()
  const start = performance.now()
  const result = spawnSync(
    process.execPath,
    [
      '--test',
      '--test-reporter=spec',
      '--test-reporter=junit',
      '--test-reporter-destination=stdout',
      `--test-reporter-destination=${join(reports, 'junit.xml')}`,
      ...tests,
    ],
    {
      cwd: fixture.vault,
      env,
      detached: true,
      encoding: 'utf8',
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: 4 * 1024 * 1024,
    },
  )
  // Terminate only the process group created by this run, never a process name.
  if (result.pid) {
    try {
      process.kill(-result.pid, 'SIGKILL')
    } catch (error) {
      if (error.code !== 'ESRCH') throw error
    }
  }
  const report = {
    schemaVersion: 1,
    runId: fixture.runId,
    status: result.status === 0 && !result.error ? 'passed' : 'failed',
    startedAt,
    durationMs: Math.round(performance.now() - start),
    runtime: {
      node: process.versions.node,
      executable: process.execPath,
      platform: process.platform,
      arch: process.arch,
      osRelease: release(),
    },
    tests,
    exitCode: result.status,
    signal: result.signal,
    error: result.error?.message ?? null,
  }
  const output = (result.stdout ?? '') + (result.stderr ?? '')
  writeFileSync(join(reports, 'output.txt'), output, {
    flag: 'wx',
    mode: 0o600,
  })
  writeFileSync(
    join(reports, 'result.json'),
    JSON.stringify(report, null, 2) + '\n',
    { flag: 'wx', mode: 0o600 },
  )
  return { ...fixture, ...report, output }
}
