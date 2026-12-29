import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import runtime from '../dist/runtime/packages/sidecar/host.cjs'
import { reserveJob } from '../dist/runtime/packages/sidecar/receipts.mjs'
import { loadWasm } from '../dist/runtime/packages/sidecar/vt.mjs'
import type { CreateTerminal } from '../packages/sidecar/src/types.ts'

const host = runtime as typeof import('../packages/sidecar/src/host.ts').default
const pty = createRequire(
  new URL('../packages/sidecar/package.json', import.meta.url),
)('@lydell/node-pty')
const bin = resolve(process.argv[2]!)
const create = (await loadWasm()).createTerminal as CreateTerminal
const cwd = realpathSync(mkdtempSync('/tmp/pt-tui-'))
const env = {
  HOME: cwd,
  XDG_STATE_HOME: join(cwd, 'state'),
  TMPDIR: cwd,
  TERM: 'xterm-256color',
  LANG: 'C.UTF-8',
  PATH: dirname(process.execPath) + ':/usr/bin:/bin',
  POTTY_CLI: join(cwd, 'read-only.mjs'),
}
const cli = new URL('../dist/runtime/apps/cli/potty.mjs', import.meta.url)
const requests = () =>
  readFileSync(join(cwd, 'requests'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
const grid = { cols: 100, rows: 18 }
type Driver = {
  write(input: string): void
  expect(...texts: string[]): Promise<string>
}

async function dashboard(
  args: string[],
  drive: (app: Driver) => Promise<void>,
) {
  const view = create({ ...grid, scrollbackLimit: 0 })
  const app = pty.spawn(bin, args, { cwd, env, ...grid })
  const modes = new Set(['\x1b[?2004h', '\x1b[?2004l', '\x1b[?1049l'])
  let tail = '',
    screenNumber = 0,
    ended = false
  const exit = Promise.withResolvers<number>()
  app.onExit(({ exitCode }: { exitCode: number }) => {
    ended = true
    exit.resolve(exitCode)
  })
  app.onData((chunk: string) => {
    // Keep only enough bytes to identify mode changes split across reads.
    const data = tail + chunk
    for (const sequence of modes)
      if (data.includes(sequence)) modes.delete(sequence)
    tail = data.slice(-8)
    view.feed(Buffer.from(chunk))
    const reply = view.readReplies()
    if (reply.length) app.write(Buffer.from(reply).toString())
  })
  const driver: Driver = {
    write: (input) => app.write(input),
    async expect(...texts) {
      screenNumber++
      // Inspect only the current screen. Ratatui redraws individual spans
      // and the old job may still appear earlier in the terminal byte stream.
      for (let i = 0; i < 500 && !ended; i++) {
        const screen = view
          .snapshot()
          .visibleLines.map((line) => line.text)
          .join('\n')
        if (texts.every((text) => screen.includes(text))) return screen
        await delay(20)
      }
      throw Error('Dashboard did not reach expected screen ' + screenNumber)
    },
  }
  try {
    await drive(driver)
    app.write('q')
    assert.equal(
      await Promise.race([exit.promise, delay(5000, -1, { ref: false })]),
      0,
    )
    assert.equal(modes.size, 0, 'Dashboard did not restore terminal modes')
  } finally {
    if (!ended) {
      app.kill()
      await Promise.race([exit.promise, delay(2000, undefined, { ref: false })])
    }
    view.dispose()
  }
}

const binding = host.projectBinding(cwd, {
  stateRoot: join(env.XDG_STATE_HOME, 'potty'),
})
const manager = host.connectProject(binding, { cleanOnly: true, tasks: true })
try {
  assert.ok(manager.owned && !manager.persistent)
  const receipt = randomUUID(),
    missing = randomUUID(),
    unknown = randomUUID()
  // Trace the dashboard's exact arguments. No other CLI operation can reach
  // the project, even if a future dashboard accidentally tries to start a job.
  writeFileSync(
    env.POTTY_CLI,
    `#!${process.execPath}
import { appendFileSync } from 'node:fs'
const args = process.argv.slice(2)
appendFileSync('requests', JSON.stringify(args) + '\\n')
if (args.length !== 2 || !(args[0] === 'jobs' && args[1] === '--json' ||
  args[0] === 'status' && ${JSON.stringify([receipt, missing, unknown])}.includes(args[1]))) process.exit(2)
await import(${JSON.stringify(cli.href)})
`,
    { flag: 'wx', mode: 0o700 },
  )
  const task = await manager.open(
    () => {},
    undefined,
    { mode: 'clean' },
    {
      name: 'dispatch',
      receiptId: receipt,
      argv: ['/bin/sh', '-c', 'echo once >> launches; exit 7'],
    },
  )
  await Promise.race([
    task.closed,
    delay(10_000, undefined, { ref: false }).then(() => {
      throw Error('Dashboard fixture task did not exit')
    }),
  ])
  assert.notEqual(task.id, receipt)
  const jobs = ['jobs', '--json']
  const status = ['status', receipt]
  const paste = (value: string) => '\x1b[200~' + value + '\x1b[201~'
  await dashboard([], async ({ expect, write }) => {
    await expect('Project jobs', task.id, 'dispatch', 'exit 7')
    await manager.stop()
    // A real reservation without a recorded outcome must stay unknown.
    reserveJob(binding.directory, unknown, randomUUID())
    write('r')
    await expect('No jobs in this project', 'Press s')
    write('s')
    await expect('Receipt UUID')
    write(paste(receipt + '\n'))
    await expect('Invalid receipt')
    write('\x1b')
    await expect('No jobs in this project')
    write('s' + paste(receipt))
    await expect('Receipt UUID', receipt)
    assert.deepEqual(requests(), [jobs, jobs])
    write('\r')
    await expect('Receipt status', receipt, task.id, 'exit 7')
    write('rs')
    await expect('Receipt UUID')
    write(missing + '\r')
    const error = await expect('Lookup failed', missing, 'before retrying')
    assert.ok(!error.includes(task.id) && !error.includes('exit 7'))
    write('s' + unknown + '\r')
    await expect('unknown', unknown, 'before retrying')
    write('\x1b')
    await expect('No jobs in this project')
  })
  await dashboard([receipt], async ({ expect }) => {
    await expect('Receipt status', receipt, task.id, 'exit 7')
  })
  assert.deepEqual(requests(), [
    jobs,
    jobs,
    status,
    status,
    ['status', missing],
    ['status', unknown],
    jobs,
    status,
  ])
  assert.equal(readFileSync(join(cwd, 'launches'), 'utf8'), 'once\n')
  assert.equal(
    host.connectProject(binding, { existingOnly: true, cleanOnly: true }),
    null,
  )
  console.log(
    'Recovered exit 7 in the open dashboard and a new view after shutdown. All queries were read-only.',
  )
} finally {
  await manager.close()
  rmSync(cwd, { recursive: true, force: true })
}
