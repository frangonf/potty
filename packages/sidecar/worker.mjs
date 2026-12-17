// The manager owns this private pipe pair for the lifetime of one shell.
import { createRequire } from 'node:module'
import { createShellLaunch } from './shell.mjs'
import context from './context.cjs'
import { TaskTranscript } from './transcript.mjs'
import wire from '../protocol/wire.cjs'
/** @import { IPty } from '@lydell/node-pty' */
/** @import { Grid } from '@potty/protocol' */
/** @import { CreateTerminal, Terminal } from './src/types.ts' */
/** @type {typeof import('@lydell/node-pty')} */
const { spawn } = createRequire(import.meta.url)('@lydell/node-pty')
/** @param {CreateTerminal} createTerminal */
export function runSession(createTerminal) {
  function reply() {
    const bytes = terminal?.readReplies?.()
    if (bytes?.length) write(bytes)
  }
  // In Node the adapter allocates Buffers, which the PTY binding requires.
  /** @param {Uint8Array} bytes */
  function write(bytes) {
    pty?.write(/** @type {Buffer} */ (bytes))
  }
  /** @type {Grid} */
  let size
  /** @type {IPty | null} */
  let pty = null
  /** @type {Terminal | null} */
  let terminal = null
  /** @type {NodeJS.Timeout | null} */
  let frameTimer = null
  /** @type {NodeJS.Timeout | undefined} */
  let killTimer
  let stopped = false,
    scrolled = false,
    lastFrame = 0,
    dirty = false,
    blocked = false
  let buffer = ''
  const handshakeTimer = setTimeout(() => fail('Handshake timeout'), 5000)
  /** @param {object} message */
  const send = (message) => {
    blocked = !process.stdout.write(JSON.stringify(message) + '\n')
  }
  function finish(code = process.exitCode || 0) {
    clearTimeout(handshakeTimer)
    clearTimeout(frameTimer ?? undefined)
    clearTimeout(killTimer)
    terminal?.dispose()
    terminal = null
    process.stdin.pause()
    // A dead reader must not strand a worker during shutdown.
    setTimeout(() => process.exit(1), 3000).unref()
    process.stdout.end(() => process.exit(code))
  }
  function close() {
    if (stopped) return
    stopped = true
    clearTimeout(frameTimer ?? undefined)
    if (!pty) return finish()
    pty.kill('SIGHUP')
    killTimer = setTimeout(() => {
      pty?.kill('SIGKILL')
    }, 1000)
  }
  /** @param {string} message */
  function fail(message) {
    process.stderr.write(message + '\n')
    process.exitCode = 1
    close()
  }
  function flush() {
    frameTimer = null
    if (!dirty || blocked || stopped || !terminal) return
    dirty = false
    lastFrame = performance.now()
    send({
      type: 'snapshot',
      snapshot: terminal.snapshot({ includeCells: true }),
    })
  }
  function schedule() {
    dirty = true
    if (!frameTimer && !blocked && !stopped)
      frameTimer = setTimeout(
        flush,
        Math.max(5, 33 - (performance.now() - lastFrame)),
      )
  }
  process.stdout.on('drain', () => {
    blocked = false
    if (dirty) schedule()
  })
  process.stdout.on('error', close)
  /** @param {any} m */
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
  /** @param {any} m */
  function receive(m) {
    if (stopped) return
    if (!pty) {
      if (m?.type !== 'hello' || m.version !== 1 || !dimensions(m))
        throw new Error('Incompatible handshake')
      const { guarded, directory } = context.validateContext(
        m.vault,
        m.runId,
        m,
      )
      const profile = m.profile || { mode: guarded ? 'clean' : 'user' }
      wire.validateProfile(profile)
      if (guarded && profile.mode !== 'clean')
        throw new Error('User shell is disabled in the guarded diagnostic')
      if (profile.mode === 'user') context.validateEnvironment(m.environment)
      const shell = createShellLaunch(profile, {
        directory,
        environment: m.environment,
      })
      size = m
      if (m.argv) {
        if (guarded) throw new Error('Task launches disabled')
        wire.validateArgv(m.argv)
        shell.executable = m.argv[0]
        shell.args = m.argv.slice(1)
        shell.source = 'task'
      }
      terminal = createTerminal({
        cols: m.cols,
        rows: m.rows,
        scrollbackLimit: m.scrollback ?? 5000,
      })
      pty = spawn(shell.executable, shell.args, {
        cols: m.cols,
        rows: m.rows,
        encoding: null,
        cwd: context.shellFolder(m.vault, m.folder),
        env: shell.env,
      })
      clearTimeout(handshakeTimer)
      const transcript =
        m.argv && m.capture === true ? new TaskTranscript() : null
      pty.onData((data) => {
        // encoding: null delivers bytes. The binding's types only cover strings.
        const bytes = /** @type {Buffer} */ (/** @type {unknown} */ (data))
        if (terminal && !stopped) {
          try {
            transcript?.push(bytes)
            terminal.feed(bytes)
            reply()
            schedule()
          } catch (error) {
            fail(error.message)
          }
        }
      })
      pty.onExit((event) => {
        pty = null
        // A single final write may queue behind the in-flight snapshot. The
        // writable preserves order through end(), even before a drain event.
        blocked = false
        flush()
        const captured = stopped ? null : transcript?.finish()
        stopped = true
        send({
          type: 'exit',
          exitCode: event.exitCode,
          signal: event.signal,
          transcript: captured,
        })
        finish(process.exitCode || 0)
      })
      send({
        type: 'ready',
        version: 1,
        pid: pty.pid,
        shell: {
          mode: shell.mode,
          executable: shell.executable,
          source: shell.source,
        },
      })
      schedule()
      return
    }
    if (m?.type === 'close') return close()
    if (!terminal) return
    wire.validateRequest(m)
    if (
      ['input', 'paste', 'key'].includes(m.type) &&
      /** @type {{ action?: string }} */ (m).action !== 'release' &&
      scrolled
    ) {
      terminal.bottom?.()
      scrolled = false
      schedule()
    }
    if (m.type === 'input') pty.write(m.text)
    else if (m.type === 'key') {
      const bytes = terminal.encodeKey(m.code, m.mods, m.text, m.action)
      if (bytes.length) write(bytes)
    } else if (m.type === 'paste') {
      if (terminal.paste(m.text) === 'refused' && !blocked)
        send({
          type: 'notice',
          message:
            'Paste refused. Multiline text needs bracketed paste. Check for control characters.',
        })
      reply()
    } else if (m.type === 'focus') {
      const bytes = terminal.focus(m.focused)
      if (bytes) pty.write(bytes)
    } else if (m.type === 'mouse') {
      if (m.x >= size.cols || m.y >= size.rows) return
      const bytes = terminal.encodeMouse(m, {
        geometry: {
          cellWidth: 1,
          cellHeight: 1,
          screenWidth: size.cols,
          screenHeight: size.rows,
        },
      })
      if (bytes.length) write(bytes)
    } else if (m.type === 'scroll') {
      scrolled = true
      terminal.scroll(m.delta)
      schedule()
    } else if (m.type === 'resize') {
      size = m
      pty.resize(m.cols, m.rows)
      terminal.resize(m.cols, m.rows)
      reply()
      schedule()
    } else throw new Error('Invalid session message')
  }
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk) => {
    buffer += chunk
    if (Buffer.byteLength(buffer) > wire.MAX_STARTUP_BYTES) {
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
}
