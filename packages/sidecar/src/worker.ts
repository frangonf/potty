// The manager owns this private pipe pair for the lifetime of one shell.
import { createRequire } from 'node:module'
import { createShellLaunch } from './shell.ts'
import context from './context.ts'
import { TaskTranscript } from './transcript.ts'
import wire from '../../protocol/src/wire.ts'
import type { IPty } from '@lydell/node-pty'

import type { Grid } from '@potty/protocol'

import type {
  CreateTerminal,
  Environment,
  PixelSize,
  Terminal,
} from './types.ts'

const { spawn }: typeof import('@lydell/node-pty') = createRequire(
  import.meta.url,
)('@lydell/node-pty')

export function resizePty(
  pty: Pick<IPty, 'resize'>,
  size: Grid,
  pixels?: PixelSize,
) {
  try {
    if (pixels) pty.resize(size.cols, size.rows, pixels)
    else pty.resize(size.cols, size.rows)
    return true
  } catch (error: unknown) {
    // On Linux the master can close before node-pty delivers onExit.
    // A reused descriptor may refer to a non-terminal by then (ENOTTY).
    // Its native binding reports the errno in the ioctl message.
    if (
      error instanceof Error &&
      /^ioctl\(2\) failed, (EBADF|EIO|ENOTTY)$/.test(error.message)
    )
      return false
    throw error
  }
}

export function runSession(createTerminal: CreateTerminal) {
  function reply() {
    const bytes = terminal?.readReplies?.()
    if (bytes?.length) write(bytes)
  }
  // In Node the adapter allocates Buffers, which the PTY binding requires.

  function write(bytes: Uint8Array) {
    pty?.write(bytes as Buffer)
  }

  let size: Grid

  let pty: IPty | null = null

  let terminal: Terminal | null = null

  let frameTimer: NodeJS.Timeout | null = null
  let animationTimer: NodeJS.Timeout | undefined
  let watched = true

  let killTimer: NodeJS.Timeout | undefined
  let stopped = false,
    scrolled = false,
    lastFrame = 0,
    dirty = false,
    blocked = false
  let buffer = ''
  const handshakeTimer = setTimeout(() => fail('Handshake timeout'), 5000)

  const pictures = wire.imageWriter()
  const send = (message: object) => {
    const { prefix, body } = pictures.encode(message)
    blocked = !process.stdout.write(prefix + body)
  }
  function finish(code = process.exitCode || 0) {
    clearTimeout(handshakeTimer)
    clearTimeout(animationTimer)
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
    clearTimeout(animationTimer)
    clearTimeout(frameTimer ?? undefined)
    if (!pty) return finish()
    pty.kill('SIGHUP')
    killTimer = setTimeout(() => {
      pty?.kill('SIGKILL')
    }, 1000)
  }

  function fail(message: string) {
    process.stderr.write(message + '\n')
    process.exitCode = 1
    close()
  }
  function flush(final = false) {
    clearTimeout(frameTimer ?? undefined)
    frameTimer = null
    if (!dirty || blocked || stopped || !terminal) return
    if (!final && terminal.held?.()) {
      frameTimer = setTimeout(flush, 16)
      return
    }
    dirty = false
    lastFrame = performance.now()
    send({
      type: 'snapshot',
      snapshot: terminal.snapshot({ includeCells: true }),
    })
    const delay = terminal.nextFrame?.()
    if (!final && watched && delay !== undefined)
      animationTimer = setTimeout(
        () => {
          dirty = true
          flush()
        },
        Math.min(delay, 2147483647),
      )
  }
  function schedule() {
    clearTimeout(animationTimer)
    dirty = true
    if (!frameTimer && !blocked && !stopped)
      frameTimer = setTimeout(
        flush,
        Math.max(
          5,
          (terminal?.hasImages?.() ? 16 : 33) - (performance.now() - lastFrame),
        ),
      )
  }
  process.stdout.on('drain', () => {
    blocked = false
    if (dirty) schedule()
  })
  process.stdout.on('error', close)

  function receive(m: unknown) {
    if (stopped) return
    if (!wire.isRecord(m)) throw Error('Invalid session message')
    if (!pty) {
      if (
        m.type !== 'hello' ||
        m.version !== 1 ||
        !wire.dimensions(m) ||
        typeof m.vault !== 'string' ||
        typeof m.runId !== 'string' ||
        (m.guarded !== undefined && typeof m.guarded !== 'boolean') ||
        (m.directory !== undefined && typeof m.directory !== 'string')
      )
        throw new Error('Incompatible handshake')
      const { guarded, directory } = context.validateContext(m.vault, m.runId, {
        guarded: m.guarded,
        directory: m.directory,
      })
      const launch = {
        type: 'spawn' as const,
        cols: m.cols,
        rows: m.rows,
        argv: m.argv,
        capture: m.capture,
        folder: m.folder,
        scrollback: m.scrollback,
        profile: m.profile,
      }
      wire.validateRequest(launch)
      const profile = launch.profile ?? { mode: guarded ? 'clean' : 'user' }
      if (guarded && profile.mode !== 'clean')
        throw new Error('User shell is disabled in the guarded diagnostic')
      let environment: Environment | undefined
      if (profile.mode === 'user') {
        context.validateEnvironment(m.environment)
        environment = m.environment
      }
      const shell = createShellLaunch(profile, {
        directory,
        environment,
      })
      size = m
      if (launch.argv) {
        if (guarded) throw new Error('Task launches disabled')
        wire.validateArgv(launch.argv)
        shell.executable = launch.argv[0]
        shell.args = launch.argv.slice(1)
        shell.source = 'task'
      }
      terminal = createTerminal({
        cols: m.cols,
        rows: m.rows,
        scrollbackLimit: launch.scrollback ?? 5000,
      })
      pty = spawn(shell.executable, shell.args, {
        cols: m.cols,
        rows: m.rows,
        encoding: null,
        cwd: context.shellFolder(m.vault, launch.folder),
        env: shell.env,
      })
      clearTimeout(handshakeTimer)
      const transcript =
        launch.argv && launch.capture === true ? new TaskTranscript() : null
      pty.onData((data) => {
        // encoding: null delivers bytes. The binding's types only cover strings.
        const bytes = data as unknown as Buffer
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
        flush(true)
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
    if (m.type === 'watch' && typeof m.attached === 'boolean') {
      watched = m.attached
      if (!watched) clearTimeout(animationTimer)
      else if (terminal.hasImages?.()) schedule()
      return
    }
    wire.validateRequest(m)
    if (scrolled && wire.followsInput(m)) {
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
      // Leave the final grid intact and let onExit supply the task status.
      if (!terminal.configure(m, (pixels) => resizePty(pty!, m, pixels))) return
      size = m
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
