import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { runBench } from './run.mjs'

function workspace(t, source) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'potty-bench-run-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const probes = join(root, 'packages/sidecar/probes')
  mkdirSync(probes, { recursive: true })
  writeFileSync(join(probes, 'fixture.test.mjs'), source)
  return root
}

test('runs real Node tests with a fresh vault and allowlisted environment, retaining JUnit and metadata', (t) => {
  const root = workspace(
    t,
    `
    import assert from 'node:assert/strict'
    import { writeFileSync } from 'node:fs'
    import { test } from 'node:test'
    test('environment contract', () => {
      assert.equal(process.env.POTTY_UNRELATED_SECRET, undefined)
      assert.equal(process.env.NODE_OPTIONS, undefined)
      assert.equal(process.env.NODE_PATH, undefined)
      assert.equal(process.env.ELECTRON_RUN_AS_NODE, undefined)
      writeFileSync('context.json', JSON.stringify({cwd: process.cwd(), env: process.env}))
    })
  `,
  )
  const injected = {
    POTTY_UNRELATED_SECRET: 'do-not-inherit',
    NODE_OPTIONS: '--invalid-test-option',
    NODE_PATH: '/must-not-be-used',
    ELECTRON_RUN_AS_NODE: '1',
  }
  const previous = Object.fromEntries(
    Object.keys(injected).map((key) => [key, process.env[key]]),
  )
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  Object.assign(process.env, injected)
  const result = runBench(root)
  assert.equal(result.status, 'passed', result.output)
  const context = JSON.parse(readFileSync(join(result.vault, 'context.json')))
  assert.equal(context.cwd, result.vault)
  assert.equal(context.env.HOME, join(result.directory, 'home'))
  assert.equal(context.env.TMPDIR, join(result.directory, 'tmp'))
  assert.equal(context.env.XDG_CONFIG_HOME, join(result.directory, 'config'))
  assert.equal(context.env.PATH, '/usr/bin:/bin')
  const report = JSON.parse(
    readFileSync(join(result.directory, 'reports', 'result.json')),
  )
  assert.equal(report.status, 'passed')
  assert.equal(report.exitCode, 0)
  assert.equal(report.runtime.node, process.versions.node)
  assert.match(
    readFileSync(join(result.directory, 'reports', 'junit.xml'), 'utf8'),
    /environment contract/,
  )
})

test('an assertion failure remains failed and its diagnostics are retained', (t) => {
  const root = workspace(
    t,
    `
    import assert from 'node:assert/strict'
    import { test } from 'node:test'
    test('intentional failure', () => assert.equal('actual', 'expected'))
  `,
  )
  const result = runBench(root)
  assert.equal(result.status, 'failed')
  assert.notEqual(result.exitCode, 0)
  assert.match(result.output, /intentional failure/)
  assert.match(
    readFileSync(join(result.directory, 'reports', 'junit.xml'), 'utf8'),
    /<failure/,
  )
  assert.equal(
    JSON.parse(readFileSync(join(result.directory, 'reports', 'result.json')))
      .status,
    'failed',
  )
})

test('refuses to report an empty test selection as a passing run', (t) => {
  const root = workspace(t, '')
  unlinkSync(join(root, 'packages/sidecar/probes/fixture.test.mjs'))
  assert.throws(() => runBench(root), /No probe tests/)
})

test('a deadline failure is recorded instead of hanging or returning success', (t) => {
  const root = workspace(
    t,
    'await new Promise((resolve) => setTimeout(resolve, 1000))',
  )
  const result = runBench(root, { timeoutMs: 100 })
  assert.equal(result.status, 'failed')
  assert.equal(result.signal, 'SIGKILL')
  assert.match(result.error, /ETIMEDOUT/)
  assert.equal(
    JSON.parse(readFileSync(join(result.directory, 'reports', 'result.json')))
      .status,
    'failed',
  )
})

test('cleans up a leftover child in its own test process group', async (t) => {
  const root = workspace(
    t,
    `
    import { spawn } from 'node:child_process'
    import { writeFileSync } from 'node:fs'
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: 'ignore' })
    child.unref()
    writeFileSync('child.pid', String(child.pid))
  `,
  )
  const result = runBench(root)
  const pid = Number(readFileSync(join(result.vault, 'child.pid'), 'utf8'))
  t.after(() => {
    try {
      process.kill(pid, 'SIGKILL')
    } catch (error) {
      if (error.code !== 'ESRCH') throw error
    }
  })
  assert.equal(result.status, 'passed', result.output)
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})

test('CLI prepares only under its own workspace, even when invoked from elsewhere', (t) => {
  const root = workspace(t, '')
  cpSync(
    fileURLToPath(new URL('.', import.meta.url)),
    join(root, 'testbench'),
    { recursive: true },
  )
  const result = spawnSync(
    process.execPath,
    [join(root, 'testbench/cli.mjs'), 'prepare'],
    {
      cwd: '/',
      encoding: 'utf8',
      timeout: 5000,
      killSignal: 'SIGKILL',
    },
  )
  assert.equal(result.status, 0, result.stderr)
  const fixture = JSON.parse(result.stdout)
  assert.equal(fixture.status, 'prepared')
  assert.ok(fixture.vault.startsWith(join(root, '.potty-dev', 'run-')))
  assert.ok(readFileSync(join(fixture.vault, '.potty-fixture.json')))
})

test('CLI runs the suite and propagates failed assertions as a nonzero exit', (t) => {
  const root = workspace(
    t,
    `import { test } from 'node:test'; test('bad', () => { throw new Error('expected fixture failure') })`,
  )
  cpSync(
    fileURLToPath(new URL('.', import.meta.url)),
    join(root, 'testbench'),
    { recursive: true },
  )
  const result = spawnSync(
    process.execPath,
    [join(root, 'testbench/cli.mjs'), 'run'],
    {
      cwd: '/',
      encoding: 'utf8',
      timeout: 5000,
      killSignal: 'SIGKILL',
    },
  )
  assert.equal(result.status, 1)
  assert.equal(JSON.parse(result.stdout).status, 'failed')
  assert.match(result.stderr, /expected fixture failure/)
})

test('CLI refuses arbitrary destination or executable arguments without creating a vault', (t) => {
  const root = workspace(t, '')
  cpSync(
    fileURLToPath(new URL('.', import.meta.url)),
    join(root, 'testbench'),
    { recursive: true },
  )
  const result = spawnSync(
    process.execPath,
    [join(root, 'testbench/cli.mjs'), 'prepare', '/unrelated-target'],
    {
      encoding: 'utf8',
      timeout: 5000,
      killSignal: 'SIGKILL',
    },
  )
  assert.equal(result.status, 1)
  assert.match(result.stderr, /no target paths or executables/)
  assert.equal(existsSync(join(root, '.potty-dev')), false)
})
