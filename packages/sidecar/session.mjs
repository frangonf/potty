// Development session: one private pipe pair owns one shell. No persistence.
import { createRequire } from 'node:module'
import { readFileSync, realpathSync, lstatSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createTerminal } from '@coder/libghostty-vt-node'
import { resolveShell } from './shell.mjs'
const { spawn } = createRequire(import.meta.url)('@lydell/node-pty')
let pty,
  terminal,
  frameTimer,
  killTimer,
  stopped = false,
  dirty = false,
  blocked = false
let buffer = ''
const handshakeTimer = setTimeout(() => fail('Handshake timeout'), 5000)
const send = (message) => {
  blocked = !process.stdout.write(JSON.stringify(message) + '\n')
}
function finish(code = process.exitCode || 0) {
  clearTimeout(handshakeTimer)
  clearTimeout(frameTimer)
  clearTimeout(killTimer)
  terminal?.dispose()
  terminal = null
  process.stdin.pause()
  process.stdout.end(() => process.exit(code))
}
function close() {
  if (stopped) return
  stopped = true
  clearTimeout(frameTimer)
  if (!pty) return finish()
  pty.kill('SIGHUP')
  killTimer = setTimeout(() => {
    pty.kill('SIGKILL')
  }, 1000)
}
function fail(message) {
  process.stderr.write(message + '\n')
  process.exitCode = 1
  close()
}
function flush() {
  frameTimer = null
  if (!dirty || blocked || stopped || !terminal) return
  dirty = false
  send({
    type: 'snapshot',
    snapshot: terminal.snapshot({ includeCells: true }),
  })
}
function schedule() {
  dirty = true
  if (!frameTimer && !blocked && !stopped) frameTimer = setTimeout(flush, 33)
}
process.stdout.on('drain', () => {
  blocked = false
  if (dirty) schedule()
})
process.stdout.on('error', close)
function dimensions(m) {
  return (
    Number.isInteger(m.cols) &&
    m.cols >= 2 &&
    m.cols <= 240 &&
    Number.isInteger(m.rows) &&
    m.rows >= 2 &&
    m.rows <= 100
  )
}
function receive(m) {
  if (stopped) return
  if (!pty) {
    if (m?.type !== 'hello' || m.version !== 1 || !dimensions(m))
      throw new Error('Incompatible handshake')
    if (typeof m.vault !== 'string' || realpathSync(m.vault) !== m.vault)
      throw new Error('Wrong vault path')
    const marker = join(m.vault, '.potty-fixture.json')
    if (!lstatSync(marker).isFile()) throw new Error('Invalid fixture marker')
    const fixture = JSON.parse(readFileSync(marker, 'utf8'))
    if (
      fixture.schemaVersion !== 1 ||
      fixture.runId !== m.runId ||
      typeof m.runId !== 'string'
    )
      throw new Error('Wrong fixture identity')
    const root = dirname(m.vault)
    for (const name of ['home', 'tmp', 'config', 'cache', 'state', 'data'])
      if (realpathSync(join(root, name)) !== join(root, name))
        throw new Error('Unsafe environment path')
    terminal = createTerminal({
      cols: m.cols,
      rows: m.rows,
      scrollbackLimit: 0,
    })
    // Fixture sessions never inherit the product's account-shell default.
    const shell = resolveShell({ mode: 'clean' })
    pty = spawn(shell.executable, ['--noprofile', '--norc', '+H', '-i'], {
      cols: m.cols,
      rows: m.rows,
      encoding: null,
      cwd: m.vault,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: join(root, 'home'),
        TMPDIR: join(root, 'tmp'),
        XDG_CONFIG_HOME: join(root, 'config'),
        XDG_CACHE_HOME: join(root, 'cache'),
        XDG_STATE_HOME: join(root, 'state'),
        XDG_DATA_HOME: join(root, 'data'),
        TERM: 'vt100',
        LANG: 'en_US.UTF-8',
        PS1: 'potty$ ',
        HISTFILE: '/dev/null',
      },
    })
    clearTimeout(handshakeTimer)
    pty.onData((bytes) => {
      if (terminal && !stopped) {
        terminal.feed(bytes)
        schedule()
      }
    })
    pty.onExit((event) => {
      pty = null
      flush()
      send({ type: 'exit', exitCode: event.exitCode })
      finish(process.exitCode || 0)
    })
    send({ type: 'ready', version: 1, pid: pty.pid })
    schedule()
    return
  }
  if (
    m?.type === 'input' &&
    typeof m.text === 'string' &&
    Buffer.byteLength(m.text) <= 16384
  )
    pty.write(m.text)
  else if (m?.type === 'resize' && dimensions(m)) {
    pty.resize(m.cols, m.rows)
    terminal.resize(m.cols, m.rows)
    schedule()
  } else if (m?.type === 'close') close()
  else throw new Error('Invalid session message')
}
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  if (buffer.length > 65536) {
    fail('Input frame limit exceeded')
    return
  }
  let end
  while (!stopped && (end = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, end)
    buffer = buffer.slice(end + 1)
    try {
      receive(JSON.parse(line))
    } catch (error) {
      fail(error.message)
    }
  }
})
process.stdin.on('end', close)
process.stdin.on('error', close)
process.on('SIGTERM', close)
process.on('SIGINT', close)
