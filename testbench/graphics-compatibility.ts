// Optional Linux interoperability run. The caller supplies already verified
// tg and Ladybird builds. No downloads, shell, login profile, network or SSH.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { parseArgs } from 'node:util'
import { sshFixture } from './graphics-ssh.ts'
import { loadWasm } from '../dist/runtime/packages/sidecar/vt.mjs'
import wire from '../dist/runtime/packages/protocol/wire.cjs'
import type { Snapshot } from '../packages/protocol/src/index.ts'

const { values } = parseArgs({
  options: {
    tg: { type: 'string' },
    runtime: { type: 'string' },
    bench: { type: 'boolean' },
    'ssh-fixture': { type: 'string' },
  },
})
function source(path: string | undefined) {
  if (!path || !isAbsolute(path) || process.platform !== 'linux')
    throw Error(
      'Use --tg /path/to/tg --runtime /path/to/runtime [--bench] on Linux',
    )
  return realpathSync(path)
}
const ssh = sshFixture(values['ssh-fixture'])
const tg = source(values.tg),
  runtime = source(values.runtime)
assert.ok(
  statSync(tg).isFile() &&
    statSync(join(runtime, 'libexec/tgk-ladybird-host')).isFile(),
)
const { spawn } = createRequire(
  new URL('../packages/sidecar/package.json', import.meta.url),
)('@lydell/node-pty')
const engine = await loadWasm()
const options = { cols: 80, rows: 24, scrollbackLimit: 50 }
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAMAAAAoyzS7AAAAA1BMVEUAAACnej3aAAAACklEQVR42mNgAAAAAgAB5Sfe/AAAAABJRU5ErkJggg==',
  'base64',
)

function sandbox(
  cwd: string,
  exchange?: { sharedMemory: string; files: string },
) {
  if (ssh && exchange) throw Error('Private mounts require a local terminal')
  const mounts = [
    '/usr',
    '/bin',
    '/lib',
    '/lib64',
    '/etc/fonts',
    '/etc/ld.so.cache',
    '/nix/store',
  ].filter((path) => existsSync(path))
  const temp = '/tmp/potty-images'
  return [
    '--unshare-all',
    '--die-with-parent',
    '--clearenv',
    ...mounts.flatMap((path) => ['--ro-bind', path, path]),
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--tmpfs',
    '/tmp',
    ...(exchange
      ? [
          '--bind',
          exchange.files,
          temp,
          '--bind',
          exchange.sharedMemory,
          '/dev/shm',
          '--setenv',
          'TMPDIR',
          temp,
        ]
      : ['--tmpfs', '/dev/shm']),
    '--ro-bind',
    runtime,
    '/opt/runtime',
    '--ro-bind',
    tg,
    '/opt/bin/tg',
    '--ro-bind',
    cwd,
    '/input',
    '--chdir',
    '/input',
    '--setenv',
    'HOME',
    '/tmp',
    '--setenv',
    'LANG',
    'C.UTF-8',
    '--setenv',
    'TERM',
    'xterm-256color',
    '--setenv',
    'COLORTERM',
    'truecolor',
    '--setenv',
    'PATH',
    '/opt/bin:/usr/bin:/bin',
    '--setenv',
    'TGK_LADYBIRD_HOST',
    '/opt/runtime/libexec/tgk-ladybird-host',
    ...(ssh?.mount ?? []),
    ...(ssh?.command ?? []),
    '/opt/bin/tg',
  ]
}

async function run(local: boolean, args: string[]) {
  const cwd = mkdtempSync('/tmp/pt-graphics-')
  const exchange = local ? engine.createIsolatedTerminal(options) : undefined
  const vt = exchange?.terminal ?? engine.createTerminal(options)
  try {
    writeFileSync(join(exchange?.files ?? cwd, 'indexed.png'), png, {
      mode: 0o600,
    })
    writeFileSync(
      join(cwd, 'bars.json'),
      JSON.stringify({
        animation: false,
        xAxis: { type: 'category', data: ['one', 'two'] },
        yAxis: { type: 'value' },
        series: [{ type: 'bar', data: [12, 26] }],
      }),
    )
    const command = args[0],
      virtual = args.includes('--placeholder')
    if (command === 'show')
      args.push((local ? '/tmp/potty-images' : '/input') + '/indexed.png')
    vt.resize(80, 24, { width: 9, height: 18 })
    const app = spawn('/usr/bin/bwrap', [...sandbox(cwd, exchange), ...args], {
      cwd,
      env: { HOME: cwd, PATH: '/usr/bin:/bin' },
      encoding: null,
      cols: 80,
      rows: 24,
    })
    const finished = Promise.withResolvers<number>()
    let tail = '',
      bytes = 0,
      replies = 0,
      frames = 0,
      error: unknown
    const inspect = () => {
      const frame: Snapshot = vt.snapshot()
      wire.validateSnapshot(frame)
      if (frame.graphics) frames++
      return frame
    }
    function fail(reason: unknown) {
      error ??= reason
      app.kill('SIGKILL')
    }
    const timeout = setTimeout(
      () => fail(Error('Timed out running ' + command)),
      90000,
    )
    const poll = setInterval(() => {
      try {
        if (!vt.held?.()) inspect()
      } catch (e) {
        fail(e)
      }
    }, 17)
    const quit =
      command === 'demo'
        ? setTimeout(() => app.write(Buffer.of(17)), 4000)
        : undefined
    app.onData((data: Buffer) => {
      try {
        bytes += data.length
        if (command === 'doctor' || command === 'bench')
          tail = (tail + data.toString('latin1')).slice(-131072)
        vt.feed(data)
        const reply = vt.readReplies()
        if (reply.length) {
          replies += reply.length
          app.write(reply)
        }
      } catch (e) {
        fail(e)
      }
    })
    app.onExit(({ exitCode, signal }: { exitCode: number; signal?: number }) =>
      finished.resolve(signal ? 128 + signal : exitCode),
    )
    try {
      app.resize(80, 24, { width: 720, height: 432 })
      const exit = await finished.promise
      if (error) throw error
      assert.equal(exit, 0, command + ' exited with ' + exit)
    } finally {
      clearInterval(poll)
      clearTimeout(quit)
      clearTimeout(timeout)
    }
    const final = inspect()
    const summary = {
      local,
      ssh: !!ssh,
      command,
      virtual,
      bytes,
      replies,
      frames,
    }
    assert.ok(replies > 0)
    if (command === 'doctor' || command === 'bench') {
      const report = JSON.parse(tail.slice(tail.lastIndexOf('{\r\n  "tg":')))
      if (command === 'doctor') {
        const { graphics, probe, cell, text_area } = report.capabilities
        assert.ok(
          report.ladybird.available && probe.complete && graphics.supported,
        )
        assert.equal(graphics.local, local)
        for (const name of [
          'file',
          'temporary_file',
          'shared_memory',
          'inline',
        ])
          assert.equal(
            graphics.transports[name].status,
            local || name === 'inline' ? 'works' : 'fails',
          )
        for (const key of ['png', 'edits', 'png_edits', 'copies'])
          assert.equal(graphics.updates[key], true)
        assert.deepEqual(cell, { width_px: 9, height_px: 18 })
        assert.deepEqual(text_area, { width_px: 720, height_px: 432 })
        console.log({
          ...summary,
          tg: report.tg.version,
          host: report.ladybird.host_version,
        })
        return
      }
      assert.ok(report.runs.length >= 3 && frames > 0)
      for (const run of report.runs) assert.ok(run.frames > 0 && run.fps > 0)
      const lost = report.runs.reduce(
        (n: number, r: { lost: number }) => n + r.lost,
        0,
      )
      console.log({ ...summary, runs: report.runs.length, lost })
      return
    }
    if (command === 'demo') {
      assert.ok(frames > 1 && !final.graphics && !final.isAltScreen)
    } else {
      assert.ok(final.graphics)
      const { placements, images } = final.graphics
      assert.equal(images.length, 1)
      assert.equal(placements.length, virtual ? 4 : 1)
      assert.equal(placements[0]!.width, command === 'show' ? 8 : 80)
      assert.equal(
        placements.reduce((n, p) => n + p.height, 0),
        command === 'show' ? 4 : 8,
      )
      assert.equal(images[0]!.width, command === 'show' ? 1 : 720)
    }
    console.log(summary)
  } finally {
    vt.dispose()
    rmSync(cwd, { recursive: true, force: true })
  }
}

await Promise.all(
  (ssh ? [false] : [true, false]).map(async (local) => {
    await run(local, ['doctor', '--json'])
    await run(local, ['show', '--cols=8', '--rows=4'])
    await run(local, ['show', '--placeholder', '--cols=8', '--rows=4'])
    await run(local, ['chart', '--rows=8', 'bars.json'])
    await run(local, ['demo'])
    if (values.bench) await run(local, ['bench', '--duration=1', '--json'])
  }),
)
