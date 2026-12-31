import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  chmodSync,
  writeFileSync,
  readFileSync,
  symlinkSync,
  lstatSync,
  existsSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { createConnection } from 'node:net'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createFixture } from '../../../testbench/fixture.mjs'
import { startManager } from '../../../dist/runtime/packages/sidecar/manager.mjs'
import wire from '../../../dist/runtime/packages/protocol/wire.cjs'

async function setup(t, configure = () => ({}), workerArgs) {
  const root = mkdtempSync(join(tmpdir(), 'potty-manager-'))
  const fixture = createFixture(root)
  const clients = []
  let manager
  t.after(async () => {
    for (const c of clients) c.socket.destroy()
    await manager?.close()
    rmSync(root, { recursive: true, force: true })
  })
  manager = await startManager(
    fixture.vault,
    fixture.runId,
    configure(fixture),
    workerArgs,
  )
  async function connect() {
    const path = relative(process.cwd(), manager.socketPath)
    const socket = createConnection({ path, allowHalfOpen: true })
    const messages = []
    let buffer = ''
    socket.setEncoding('utf8')
    socket.on('data', (chunk) => {
      buffer += chunk
      let end
      while ((end = buffer.indexOf('\n')) >= 0) {
        messages.push(JSON.parse(buffer.slice(0, end)))
        buffer = buffer.slice(end + 1)
      }
    })
    socket.on('error', () => {})
    await once(socket, 'connect')
    const send = (m) => socket.write(JSON.stringify(m) + '\n')
    async function wait(predicate) {
      const deadline = Date.now() + 5000
      while (Date.now() < deadline) {
        const m = messages.find(predicate)
        if (m) return m
        if (socket.destroyed)
          throw new Error('Connection closed: ' + JSON.stringify(messages))
        await new Promise((r) => setTimeout(r, 20))
      }
      throw new Error(
        'No matching reply: ' + JSON.stringify(messages).slice(-1500),
      )
    }
    const client = { socket, messages, send, wait }
    clients.push(client)
    return client
  }
  async function hello(c) {
    c.send({
      type: 'hello',
      version: wire.VERSION,
      vault: fixture.vault,
      runId: fixture.runId,
    })
    await c.wait((m) => m.type === 'ready')
  }
  return { fixture, manager, connect, hello }
}
const hasLine = (m, text) =>
  m.type === 'snapshot' &&
  m.snapshot.visibleLines.some((l) => l.text.trimEnd() === text)

test('a resize in flight during worker shutdown preserves the exit result', async (t) => {
  const s = await setup(t, undefined, [
    '-e',
    `process.stdin.once('data', () => {
      const ready = { type: 'ready', version: 1, pid: process.pid }
      const exit = { type: 'exit', exitCode: 7 }
      process.stdout.write([ready, exit].map(m => JSON.stringify(m)).join('\\n') + '\\n')
      setInterval(() => {
        if (require('node:fs').existsSync('release')) process.exit(0)
      }, 10)
      setTimeout(() => process.exit(1), 5000)
    })`,
  ])
  const c = await s.connect()
  await s.hello(c)
  c.send({ type: 'spawn', cols: 80, rows: 24 })
  await c.wait((m) => m.type === 'attached')
  c.send({ type: 'resize', cols: 90, rows: 24 })
  c.send({ type: 'list' })
  const reply = await c.wait((m) => ['sessions', 'error'].includes(m.type))
  writeFileSync(join(s.fixture.vault, 'release'), '')
  assert.equal(reply.type, 'sessions', reply.message)
  assert.equal(reply.sessions[0].cols, 80)
  assert.equal((await c.wait((m) => m.type === 'exit')).exitCode, 7)
})

test('user profiles reach a real PTY with startup files and inherited environment while clean sessions stay separate', async (t) => {
  const s = await setup(t, (f) => {
    rmSync(join(f.vault, '.potty-fixture.json'))
    return {
      guarded: false,
      directory: f.directory,
      environment: {
        HOME: join(f.directory, 'home'),
        PATH: '/usr/bin:/bin',
        LANG: 'en_US.UTF-8',
        POTTY_INHERITED: 'from-host',
        NODE_OPTIONS: '--potty-invalid-option',
      },
    }
  })
  writeFileSync(
    join(s.fixture.directory, 'home/.bash_profile'),
    "export POTTY_PROFILE=login; PS1='user$ '\n",
  )
  writeFileSync(join(s.fixture.directory, 'home/.bashrc'), 'exit 77\n')
  const user = await s.connect()
  await s.hello(user)
  user.send({
    type: 'spawn',
    cols: 100,
    rows: 24,
    profile: { mode: 'user', executable: '/bin/bash' },
  })
  const first = await user.wait((m) => m.type === 'attached')
  assert.equal(first.shell.mode, 'user')
  assert.equal(first.shell.executable, '/bin/bash')
  user.send({
    type: 'input',
    text: 'printf \'\\nUSER_PROFILE:%s\\nINHERITED:%s\\nUID:%s\\n\' "$POTTY_PROFILE" "$POTTY_INHERITED" "$(id -u)"\r',
  })
  await user.wait(
    (m) =>
      hasLine(m, 'USER_PROFILE:login') &&
      hasLine(m, 'INHERITED:from-host') &&
      hasLine(m, 'UID:' + process.getuid()),
  )
  const clean = await s.connect()
  await s.hello(clean)
  clean.send({ type: 'spawn', cols: 100, rows: 24, profile: { mode: 'clean' } })
  const second = await clean.wait((m) => m.type === 'attached')
  assert.equal(second.shell.mode, 'clean')
  clean.send({
    type: 'input',
    text: 'printf \'\\nCLEAN:%s:%s\\n\' "${POTTY_PROFILE-unset}" "${POTTY_INHERITED-unset}"\r',
  })
  await clean.wait((m) => hasLine(m, 'CLEAN:unset:unset'))
  assert.doesNotThrow(() => process.kill(first.pid, 0))
  user.send({ type: 'input', text: "printf '\\nORIGINAL_STILL_RUNNING\\n'\r" })
  await user.wait((m) => hasLine(m, 'ORIGINAL_STILL_RUNNING'))
})

test('malformed private startup input exits promptly without waiting for the host pipe to close', async (t) => {
  const s = await setup(t)
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(
        new URL(
          '../../../dist/runtime/packages/sidecar/manager.mjs',
          import.meta.url,
        ),
      ),
      s.fixture.vault,
      s.fixture.runId,
      '--configured',
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  )
  const closed = once(child, 'close')
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGKILL')
    await closed
  })
  child.stdin.on('error', () => {})
  child.stdin.write('{invalid}\n')
  let timer
  try {
    const result = await Promise.race([
      closed,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Malformed startup did not exit')),
          1500,
        )
      }),
    ])
    assert.notEqual(result[0], 0)
  } finally {
    clearTimeout(timer)
  }
})

test('disconnect and reattach preserve the same live shell and its current screen', async (t) => {
  const s = await setup(t)
  const first = await s.connect()
  await s.hello(first)
  first.send({ type: 'spawn', cols: 100, rows: 20 })
  const attached = await first.wait((m) => m.type === 'attached')
  first.send({
    type: 'input',
    text: "export POTTY_TOKEN=still_alive; printf '\\nBEFORE_DETACH\\n'\r",
  })
  const before = await first.wait((m) => hasLine(m, 'BEFORE_DETACH'))
  first.send({ type: 'detach' })
  await first.wait((m) => m.type === 'detached')
  first.socket.end()
  await once(first.socket, 'close')
  assert.doesNotThrow(() => process.kill(attached.pid, 0))

  const second = await s.connect()
  await s.hello(second)
  second.send({ type: 'list' })
  const list = await second.wait((m) => m.type === 'sessions')
  assert.equal(list.sessions.length, 1)
  assert.equal(list.sessions[0].id, attached.sessionId)
  assert.equal(list.sessions[0].attached, false)
  second.send({ type: 'attach', sessionId: attached.sessionId })
  const reattached = await second.wait((m) => m.type === 'attached')
  assert.equal(reattached.pid, attached.pid)
  const current = await second.wait((m) => hasLine(m, 'BEFORE_DETACH'))
  assert.ok(current.sequence >= before.sequence)
  second.send({
    type: 'input',
    text: 'printf \'\\nAFTER:%s\\n\' "$POTTY_TOKEN"\r',
  })
  const after = await second.wait((m) => hasLine(m, 'AFTER:still_alive'))
  assert.ok(after.sequence > current.sequence)
  second.send({ type: 'kill' })
  await second.wait((m) => m.type === 'exit')
  assert.throws(() => process.kill(attached.pid, 0), { code: 'ESRCH' })
})

test('a rejected connection cannot spawn a shell by continuing after its error', async (t) => {
  const s = await setup(t)
  const bad = await s.connect()
  await s.hello(bad)
  bad.send({ type: 'resize', cols: -1, rows: 20 })
  await bad.wait((m) => m.type === 'error')
  bad.send({ type: 'spawn', cols: 80, rows: 20 })
  await new Promise((r) => setTimeout(r, 150))
  const observer = await s.connect()
  await s.hello(observer)
  observer.send({ type: 'list' })
  assert.deepEqual(
    (await observer.wait((m) => m.type === 'sessions')).sessions,
    [],
  )
})

test('a slow client receives the final complete screen while another client stays responsive', async (t) => {
  const s = await setup(t)
  const slow = await s.connect()
  await s.hello(slow)
  slow.send({ type: 'spawn', cols: 240, rows: 100 })
  await slow.wait((m) => m.type === 'attached')
  slow.socket.pause()
  slow.send({
    type: 'input',
    text: "stty -echo; printf '\\033[2J\\033[H'; i=0; while [ $i -lt 50 ]; do printf 'xxxxxxxxxxxxxxxxxxxxxxxx'; i=$((i+1)); sleep 0.02; done; printf '\\nSLOW_COMPLETE\\n'\r",
  })
  await new Promise((r) => setTimeout(r, 1400))
  const observer = await s.connect()
  await s.hello(observer)
  observer.send({ type: 'list' })
  assert.equal(
    (await observer.wait((m) => m.type === 'sessions')).sessions.length,
    1,
  )
  slow.socket.resume()
  const final = await slow.wait((m) => hasLine(m, 'SLOW_COMPLETE'))
  assert.equal(
    // Count characters, not whole lines: shell diagnostics can share an output row.
    final.snapshot.visibleLines.reduce(
      (n, l) => n + (l.text.match(/x/g) || []).length,
      0,
    ),
    1200,
    JSON.stringify(final.snapshot.visibleLines.filter((l) => l.text.trim())),
  )
  const frames = slow.messages.filter((m) => m.type === 'snapshot')
  for (let i = 1; i < frames.length; i++)
    assert.ok(frames[i].sequence > frames[i - 1].sequence)
  await new Promise((r) => setTimeout(r, 200))
  const count = slow.messages.length
  await new Promise((r) => setTimeout(r, 200))
  assert.equal(
    slow.messages.length,
    count,
    'an idle terminal must not keep sending frames',
  )
})

test('incompatible, wrong-vault, busy, and malformed clients cannot disrupt another session', async (t) => {
  const s = await setup(t)
  const owner = await s.connect()
  await s.hello(owner)
  owner.send({ type: 'spawn', cols: 80, rows: 20 })
  const session = await owner.wait((m) => m.type === 'attached')
  for (const [hello, code] of [
    [
      { version: 1, vault: s.fixture.vault, runId: s.fixture.runId },
      'INCOMPATIBLE',
    ],
    [
      {
        version: wire.VERSION,
        vault: '/not-the-test-vault',
        runId: s.fixture.runId,
      },
      'WRONG_FIXTURE',
    ],
    [
      { version: wire.VERSION, vault: s.fixture.vault, runId: 'wrong' },
      'WRONG_FIXTURE',
    ],
  ]) {
    const c = await s.connect()
    c.send({ type: 'hello', ...hello })
    assert.equal((await c.wait((m) => m.type === 'error')).code, code)
    c.socket.destroy()
  }
  const busy = await s.connect()
  await s.hello(busy)
  busy.send({ type: 'attach', sessionId: session.sessionId })
  assert.equal((await busy.wait((m) => m.type === 'error')).code, 'BUSY')
  busy.socket.destroy()
  for (const invalid of [
    '{not json}\n',
    'x'.repeat(65537),
    JSON.stringify({ type: 'input', text: '界'.repeat(6000) }) + '\n',
    JSON.stringify({ type: 'spawn', cols: 241, rows: 24 }) + '\n',
    JSON.stringify({
      type: 'spawn',
      cols: 80,
      rows: 24,
      shell: { mode: 'user', executable: '/bin/sh' },
    }) + '\n',
    JSON.stringify({ type: 'list', extra: true }) + '\n',
  ]) {
    const c = await s.connect()
    await s.hello(c)
    c.socket.write(invalid)
    await c.wait((m) => m.type === 'error')
    c.socket.destroy()
  }
  await assert.rejects(
    () => startManager(s.fixture.vault, s.fixture.runId),
    /already exists/,
  )
  owner.send({ type: 'input', text: "printf '\\nOWNER_STILL_RUNNING\\n'\r" })
  await owner.wait((m) => hasLine(m, 'OWNER_STILL_RUNNING'))
  assert.doesNotThrow(() => process.kill(session.pid, 0))
})

test('refuses an unsafe IPC directory and preserves an existing endpoint', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'potty-manager-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const f = createFixture(root)
  const ipc = join(f.directory, 'ipc')
  mkdirSync(ipc, { mode: 0o700 })
  chmodSync(ipc, 0o777)
  await assert.rejects(
    () => startManager(f.vault, f.runId),
    /Unsafe socket directory/,
  )
  chmodSync(ipc, 0o700)
  const target = join(f.directory, 'test-sentinel')
  writeFileSync(target, 'leave this file unchanged')
  symlinkSync(target, join(ipc, 'sidecar.sock'))
  await assert.rejects(() => startManager(f.vault, f.runId), /already exists/)
  assert.equal(readFileSync(target, 'utf8'), 'leave this file unchanged')
  assert.equal(lstatSync(join(ipc, 'sidecar.sock')).isSymbolicLink(), true)
  await assert.rejects(() => startManager(f.vault, 'wrong'), /identity/)
})

test('bounds the number of live sessions and protects socket permissions', async (t) => {
  const s = await setup(t)
  const guarded = await s.connect()
  await s.hello(guarded)
  guarded.send({ type: 'setSessionLimit', limit: 8 })
  assert.match(
    (await guarded.wait((m) => m.type === 'error')).message,
    /Session limit unavailable/,
  )
  assert.equal(lstatSync(s.manager.socketPath).mode & 0o777, 0o600)
  assert.equal(lstatSync(join(s.fixture.directory, 'ipc')).mode & 0o777, 0o700)
  for (let i = 0; i < 4; i++) {
    const c = await s.connect()
    await s.hello(c)
    c.send({ type: 'spawn', cols: 80, rows: 20 })
    await c.wait((m) => m.type === 'attached')
    c.send({ type: 'detach' })
    await c.wait((m) => m.type === 'detached')
    c.socket.destroy()
  }
  const fifth = await s.connect()
  await s.hello(fifth)
  fifth.send({ type: 'spawn', cols: 80, rows: 20 })
  assert.equal((await fifth.wait((m) => m.type === 'error')).code, 'LIMIT')
})

test('reports the shell status even when its worker exits normally', async (t) => {
  const s = await setup(t)
  const c = await s.connect()
  await s.hello(c)
  c.send({ type: 'spawn', cols: 80, rows: 24 })
  await c.wait((m) => m.type === 'attached')
  c.send({ type: 'input', text: 'exit 7\r' })
  assert.equal((await c.wait((m) => m.type === 'exit')).exitCode, 7)
})

test('a fully styled maximum grid survives detach, attach and resize', async (t) => {
  const s = await setup(t)
  const c = await s.connect()
  await s.hello(c)
  c.send({ type: 'spawn', cols: 240, rows: 100 })
  const { sessionId } = await c.wait((m) => m.type === 'attached')
  c.send({
    type: 'input',
    text: "stty -echo; printf '\\033[H\\033[1;2;3;4;7;9;38;2;100;150;200;48;2;10;20;30m%24000s' '' | tr ' ' x; read -r line\r",
  })
  const full = (m) =>
    m.type === 'snapshot' &&
    m.snapshot.cells.filter((x) => x.text === 'x' && x.strikethrough && x.faint)
      .length === 24000
  const screen = await c.wait((m) => full(m) || m.type === 'exit')
  assert.equal(screen.type, 'snapshot', screen.message)
  c.send({ type: 'detach' })
  await c.wait((m) => m.type === 'detached')
  const second = await s.connect()
  await s.hello(second)
  second.send({ type: 'attach', sessionId })
  await second.wait(full)
  second.send({ type: 'resize', cols: 80, rows: 24 })
  await second.wait((m) => m.type === 'snapshot' && m.snapshot.cols === 80)
})

test('WASM worker answers a detached PTY query and restores the resized screen', async (t) => {
  const worker = [fileURLToPath(new URL('./wasm-session.mjs', import.meta.url))]
  if (process.env.POTTY_VT_WASM) worker.push(resolve(process.env.POTTY_VT_WASM))
  const s = await setup(t, undefined, worker)
  const c = await s.connect()
  await s.hello(c)
  c.send({ type: 'spawn', cols: 80, rows: 24 })
  const first = await c.wait((m) => m.type === 'attached')
  c.send({ type: 'resize', cols: 90, rows: 22 })
  await c.wait((m) => m.type === 'snapshot' && m.snapshot.cols === 90)
  // Synchronize through a file in the synthetic vault so the query cannot
  // reach the terminal until the client has detached.
  c.send({
    type: 'input',
    text: "stty -echo; while [ ! -f go ]; do sleep 0.02; done; printf '\\033[2J\\033[2;5H\\033[6n'; IFS= read -r -s -n 6 -t 3 response; if [[ $response = $'\\033[2;5R' ]]; then printf '\\nPTY_REPLY_OK\\n'; fi; touch done\r",
  })
  c.send({ type: 'detach' })
  await c.wait((m) => m.type === 'detached')
  writeFileSync(join(s.fixture.vault, 'go'), '')
  const deadline = Date.now() + 5000
  while (!existsSync(join(s.fixture.vault, 'done')) && Date.now() < deadline)
    await new Promise((r) => setTimeout(r, 20))
  assert.ok(existsSync(join(s.fixture.vault, 'done')))
  c.send({ type: 'attach', sessionId: first.sessionId })
  const attached = await c.wait((m) => m.type === 'attached' && m !== first)
  assert.equal(attached.pid, first.pid)
  const frame = await c.wait((m) => hasLine(m, 'PTY_REPLY_OK'))
  assert.equal(frame.snapshot.cols, 90)
  assert.equal(frame.snapshot.rows, 22)
})

test('semantic input reaches a real clean shell and refused paste leaves it usable', async (t) => {
  const s = await setup(t)
  const c = await s.connect()
  await s.hello(c)
  c.send({ type: 'spawn', cols: 80, rows: 24 })
  await c.wait((m) => m.type === 'attached')
  c.send({
    type: 'input',
    text: "stty -echo; printf '\\033[?2004l\\033[?1h\\033[2J\\033[HWAIT'; IFS= read -rsn3 -t 5 answer; if [[ $answer = $'\\033OA' ]]; then printf '\\nMODE_OK\\n'; fi",
  })
  c.send({ type: 'key', code: 'Enter', action: 'press', mods: 0 })
  await c.wait((m) => hasLine(m, 'WAIT'))
  c.send({ type: 'paste', text: 'evil\n' })
  await c.wait((m) => m.type === 'notice')
  c.send({ type: 'key', code: 'ArrowUp', action: 'press', mods: 0 })
  await c.wait((m) => hasLine(m, 'MODE_OK'))
})

test('Open here binds the shell to a real vault folder and rejects an escaping link', async (t) => {
  const s = await setup(t)
  const c = await s.connect()
  await s.hello(c)
  const dir = 'one two'
  mkdirSync(join(s.fixture.vault, dir))
  c.send({ type: 'spawn', cols: 120, rows: 24, folder: dir, scrollback: 200 })
  await c.wait((m) => m.type === 'attached')
  // The retained bench nests this vault under a longer temporary path.
  // Read a marker unique to the requested folder instead of matching a wrapped PWD.
  writeFileSync(join(s.fixture.vault, dir, 'where'), 'HERE_OK\n')
  c.send({ type: 'input', text: 'cat ./where\r' })
  await c.wait((m) => hasLine(m, 'HERE_OK'))
  c.send({ type: 'detach' })
  await c.wait((m) => m.type === 'detached')
  symlinkSync('..', join(s.fixture.vault, 'outside'))
  c.send({ type: 'spawn', cols: 80, rows: 24, folder: 'outside' })
  assert.match((await c.wait((m) => m.type === 'error')).message, /folder/)
})

test('observers follow the same screen across handoff and cannot write, resize or kill', async (t) => {
  const s = await setup(t)
  async function client() {
    const c = await s.connect()
    await s.hello(c)
    return c
  }
  const first = await client()
  first.send({ type: 'spawn', cols: 70, rows: 18 })
  const { sessionId, pid } = await first.wait((m) => m.type === 'attached')
  const observer = await client()
  observer.send({ type: 'observe', sessionId })
  assert.equal(
    (await observer.wait((m) => m.type === 'attached')).readOnly,
    true,
  )
  for (const denied of [
    { type: 'resize', cols: 10, rows: 4 },
    { type: 'input', text: 'exit\r' },
    { type: 'kill' },
    { type: 'rename', name: 'other' },
  ]) {
    const c = await client()
    c.send({ type: 'observe', sessionId })
    await c.wait((m) => m.type === 'attached')
    c.send(denied)
    assert.equal((await c.wait((m) => m.type === 'error')).code, 'READ_ONLY')
    c.socket.destroy()
  }
  first.send({ type: 'input', text: "printf '\\nBEFORE\\n'\r" })
  const before = await observer.wait((m) => hasLine(m, 'BEFORE'))
  first.send({ type: 'detach' })
  await first.wait((m) => m.type === 'detached')
  const next = await client()
  next.send({ type: 'attach', sessionId })
  assert.equal((await next.wait((m) => m.type === 'attached')).pid, pid)
  next.send({ type: 'input', text: "printf '\\nAFTER\\n'\r" })
  const after = await observer.wait((m) => hasLine(m, 'AFTER'))
  assert.ok(after.sequence > before.sequence)
  assert.equal(after.snapshot.cols, 70)
  next.send({ type: 'input', text: 'exit 7\r' })
  assert.equal((await observer.wait((m) => m.type === 'exit')).exitCode, 7)
  assert.equal((await next.wait((m) => m.type === 'exit')).exitCode, 7)
})
