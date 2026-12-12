import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'
import { writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { release } from 'node:os'
import { createFixture } from './fixture.mjs'
import { startManager } from '../packages/sidecar/manager.mjs'
import { stats } from '../packages/sidecar/probes/throughput.mjs'
import wire from '../packages/protocol/wire.cjs'

if (process.argv.length !== 2) throw new Error('Usage: pnpm bench:perf')
const root = fileURLToPath(new URL('../', import.meta.url))
const probes = join(root, 'packages/sidecar/probes')
const wasm = process.env.POTTY_VT_WASM
  ? resolve(process.env.POTTY_VT_WASM)
  : undefined
const fixture = createFixture(root)
const { vault, directory, runId } = fixture
const report = {
  runId,
  node: process.version,
  platform: process.platform,
  os: release(),
  arch: process.arch,
  wasm: wasm ? '1.1.0' : '1.0.2',
  engineRuns: [],
  sessions: [],
}

// Separate processes give each measurement an independent peak RSS.
for (const engine of ['native', 'wasm']) {
  for (const placement of ['direct', 'thread']) {
    for (let repeat = 0; repeat < 3; repeat++) {
      const child = spawnSync(
        process.execPath,
        [join(probes, 'throughput.mjs'), engine, placement],
        {
          cwd: vault,
          env: {
            PATH: '/usr/bin:/bin',
            HOME: join(directory, 'home'),
            TMPDIR: join(directory, 'tmp'),
            ...(wasm ? { POTTY_VT_WASM: wasm } : {}),
          },
          encoding: 'utf8',
          timeout: 30000,
          killSignal: 'SIGKILL',
        },
      )
      if (child.error) throw child.error
      assert.equal(child.status, 0, child.stderr)
      report.engineRuns.push(JSON.parse(child.stdout))
    }
  }
  report.sessions.push(await sessions(engine))
}
const output = join(directory, 'reports', 'performance.json')
writeFileSync(output, JSON.stringify(report, null, 2) + '\n', {
  flag: 'wx',
  mode: 0o600,
})
console.log(output)

async function sessions(engine) {
  const args =
    engine === 'native'
      ? [join(probes, 'native-session.mjs')]
      : [join(probes, 'wasm-session.mjs'), ...(wasm ? [wasm] : [])]
  const manager = await startManager(vault, runId, {}, args)
  const sockets = []
  function connect() {
    const socket = createConnection(relative(process.cwd(), manager.socketPath))
    sockets.push(socket)
    const lines = createInterface({ input: socket })[Symbol.asyncIterator]()
    const send = (m) => socket.write(JSON.stringify(m) + '\n')
    async function wait(type, marker) {
      while (true) {
        const { done, value } = await lines.next()
        assert.ok(!done, 'Socket closed while waiting for ' + type)
        const message = JSON.parse(value)
        if (message.type === 'error' || message.type === 'exit')
          throw new Error(message.message || message.type)
        if (message.type !== type) continue
        if (
          marker &&
          !message.snapshot.visibleLines.some((l) => l.text.trim() === marker)
        )
          continue
        return message
      }
    }
    async function spawn() {
      send({ type: 'hello', version: wire.VERSION, vault, runId })
      await wait('ready')
      send({ type: 'spawn', cols: 100, rows: 30 })
      return wait('attached')
    }
    return {
      socket,
      send,
      wait,
      spawn,
      input: (text) => send({ type: 'input', text }),
    }
  }
  const deadline = setTimeout(() => {
    for (const socket of sockets) socket.destroy()
  }, 30000)
  try {
    const c = connect()
    const { pid, sessionId } = await c.spawn()
    c.input(
      "stty -echo; printf '\\nREADY\\n'; while IFS= read -rsn1 key; do printf '\\nKEY_%s\\n' \"$key\"; done\r",
    )
    await c.wait('snapshot', 'READY')
    async function echo() {
      const samples = []
      for (const key of 'abcdefghijklmnopqrstuvwx') {
        const start = performance.now()
        c.input(key)
        await c.wait('snapshot', 'KEY_' + key)
        samples.push(performance.now() - start)
      }
      return samples
    }
    const idle = await echo()
    const load = connect()
    await load.spawn()
    // Keep the second PTY busy until all input samples are collected.
    load.input(
      'stty -echo; while [ ! -f stop-' +
        engine +
        " ]; do printf '%3000s\\nLOAD\\n' '' | tr ' ' x; sleep 0.02; done; printf '\\nDRAINED\\n'\r",
    )
    await load.wait('snapshot', 'LOAD')
    load.socket.pause()
    const busy = await echo()
    writeFileSync(join(vault, 'stop-' + engine), '', { flag: 'wx' })
    load.socket.resume()
    await load.wait('snapshot', 'DRAINED')
    const reattach = []
    for (let i = 0; i < 20; i++) {
      c.send({ type: 'detach' })
      await c.wait('detached')
      const start = performance.now()
      c.send({ type: 'attach', sessionId })
      assert.equal((await c.wait('attached')).pid, pid)
      await c.wait('snapshot', 'KEY_x')
      reattach.push(performance.now() - start)
    }
    return {
      engine,
      idle: stats(idle),
      busy: stats(busy),
      reattach: stats(reattach),
      samplesMs: { idle, busy, reattach },
    }
  } finally {
    clearTimeout(deadline)
    for (const socket of sockets) socket.destroy()
    await manager.close()
  }
}
