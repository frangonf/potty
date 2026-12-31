import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { paint, keyboard } from '../dist/runtime/apps/cli/tty.mjs'
const pty = createRequire(
  new URL('../packages/sidecar/package.json', import.meta.url),
)('@lydell/node-pty')
const bin = fileURLToPath(
  new URL('../dist/runtime/apps/cli/potty.mjs', import.meta.url),
)

test('TTY renderer keeps style and strips control and hidden text', () => {
  const out = paint({
    rows: 2,
    cols: 10,
    cursorVisible: false,
    cells: [
      { row: 0, col: 0, width: 1, text: 'A\x1b]52;', bold: true },
      { row: 1, col: 0, width: 1, text: 'secret', invisible: true },
    ],
  })
  assert.match(out, /1mA/)
  assert.doesNotMatch(out, /secret|\x1b\]52/)
})
test('TTY input keeps split bracketed paste intact and separates detach', () => {
  const events = []
  const feed = keyboard((m) => events.push(m))
  feed('a\x1b[20')
  feed('0~a\nb\x1b[201')
  feed('~\x1d')
  assert.deepEqual(events, [
    { type: 'input', text: 'a' },
    { type: 'paste', text: 'a\nb' },
    { type: 'detach' },
  ])
})
test('TTY discards an entire paste started before input is enabled at every split', () => {
  const paste = '\x1b[200~early\x1dtext\x1b[201~'
  for (let split = 1; split <= paste.length; split++) {
    const events = []
    const feed = keyboard((m) => events.push(m))
    feed(paste.slice(0, split), false)
    feed(paste.slice(split) + 'x\x1d')
    assert.deepEqual(
      events,
      [{ type: 'input', text: 'x' }, { type: 'detach' }],
      'split at ' + split,
    )
  }
})
test('TTY keeps new input when a blocked escape prefix is not a paste', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const events = []
  const feed = keyboard((m) => events.push(m))
  feed('\x1b[', false)
  t.mock.timers.tick(50)
  feed('x')
  assert.deepEqual(events, [{ type: 'input', text: 'x' }])
})
test('independent CLI processes create, discover, attach in a PTY and stop a foreground project', async (t) => {
  const base = realpathSync(mkdtempSync('/tmp/pc-')),
    cwd = join(base, 'project')
  mkdirSync(cwd)
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: base,
    XDG_STATE_HOME: join(base, 'state'),
    TERM: 'xterm-256color',
  }
  const args = [bin, '--clean']
  const call = (...tail) =>
    spawnSync(process.execPath, [...args, ...tail], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 8000,
    })
  for (const bad of ['0', '2.5', '9', 'eight']) {
    assert.match(call('serve', '--session-limit', bad).stderr, /session limit/i)
  }
  assert.notEqual(call('limit', '3').status, 0)
  const server = spawn(
    process.execPath,
    [...args, 'serve', '--session-limit', '1'],
    {
      env,
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  const done = once(server, 'close')
  t.after(async () => {
    server.kill()
    await done
    rmSync(base, { recursive: true, force: true })
  })
  const first = await Promise.race([once(server.stdout, 'data'), done])
  assert.match(String(first[0]), /Serving/)
  const result = call('new', '--name', 'build')
  assert.equal(result.status, 0, result.stderr)
  assert.equal(call('limit').stdout.trim(), '1')
  assert.match(call('new').stderr, /Session limit reached/)
  assert.equal(call('limit', '5').stdout.trim(), '5')
  assert.equal(JSON.parse(call('list', '--json').stdout)[0].name, 'build')
  assert.notEqual(call('stop').status, 0)
  const terminal = pty.spawn(process.execPath, [...args, 'attach', 'build'], {
    cwd,
    env,
    cols: 80,
    rows: 24,
  })
  let data = ''
  terminal.onData((x) => (data += x))
  const exited = new Promise((r) => terminal.onExit(r))
  t.after(() => {
    try {
      terminal.kill()
    } catch {}
  })
  async function waitFor(text) {
    for (let i = 0; i < 200; i++) {
      if (data.includes(text)) return
      await delay(25)
    }
    assert.fail('CLI terminal timeout ' + JSON.stringify(data.slice(-350)))
  }
  await waitFor('potty$')
  for (let i = 0; i < 4; i++) assert.equal(call('new').status, 0)
  const before = JSON.parse(call('list', '--json').stdout)
  assert.equal(before.length, 5)
  assert.equal(call('limit', '1').stdout.trim(), '1')
  assert.notEqual(call('limit', '0').status, 0)
  assert.equal(call('limit').stdout.trim(), '1')
  assert.match(call('new').stderr, /Session limit reached/)
  assert.deepEqual(
    JSON.parse(call('list', '--json').stdout).map((s) => s.pid),
    before.map((s) => s.pid),
  )
  assert.equal(call('limit', '6').stdout.trim(), '6')
  terminal.write("printf '\\nTEST_%s\\n' OK\r")
  await waitFor('TEST_OK')
  terminal.write('\x1d')
  assert.equal(
    (await Promise.race([exited, delay(5000, {}, { ref: false })])).exitCode,
    0,
  )
  assert.equal(JSON.parse(call('list', '--json').stdout)[0].attached, false)
  const job = call(
    'run',
    '--capture',
    '--name',
    'check',
    '--',
    '/bin/bash',
    '--noprofile',
    '--norc',
    '-c',
    '[ "$1" = "a b;test" ] && exit 9',
    'test',
    'a b;test',
  )
  assert.equal(job.status, 0, job.stderr)
  const id = job.stdout.trim()
  assert.equal(call('wait', id).status, 9)
  const history = call('jobs', '--json')
  assert.equal(history.status, 0, history.stderr)
  assert.ok(!history.stdout.includes('a b;test'))
  assert.equal(JSON.parse(history.stdout).find((j) => j.id === id).exitCode, 9)
  assert.equal(
    JSON.parse(history.stdout).find((j) => j.id === id).captured,
    true,
  )
  const captured = call('result', id, '--json')
  assert.equal(captured.status, 0, captured.stderr)
  assert.deepEqual(JSON.parse(captured.stdout), {
    id,
    transcript: { text: '', truncated: false },
  })
  assert.notEqual(call('result', id).status, 0)
  assert.notEqual(call('result', 'check', '--json').status, 0)
  assert.notEqual(call('result', crypto.randomUUID(), '--json').status, 0)
  assert.notEqual(call('new', '--capture').status, 0)
  assert.notEqual(call('ssh', '-oProxyCommand=test').status, 0)
  assert.equal(call('stop', '--yes').status, 0)
  assert.equal((await done)[0], 0)
})

test('a text-only attachment explains a blank graphic view without printing graphics or obscuring text', () => {
  const screen = {
    cols: 80,
    rows: 2,
    cursorVisible: false,
    cells: [{ row: 0, col: 0, width: 1, text: 'A' }],
    graphics: { images: [{ tiles: [{ rgba: 'forbidden' }] }] },
  }
  const visible = paint(screen)
  assert.ok(visible.includes('A'))
  assert.ok(visible.includes('\x1b[2;1H[Graphics hidden in this text view]'))
  assert.doesNotMatch(visible, /forbidden|_G|\x1b\]52/)
  screen.cells.push({ row: 1, col: 0, width: 1, text: 'B' })
  assert.doesNotMatch(paint(screen), /Graphics/)
  assert.doesNotMatch(
    paint({ ...screen, cells: [], graphics: undefined }),
    /Graphics/,
  )
})
