// Prototype Unix broker. Each session owns one PTY/engine worker.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import {
  chmodSync,
  writeFileSync,
  unlinkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
} from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import wire from '../../protocol/src/wire.ts'
import { reserveJob, finishJob } from './receipts.ts'
import { createJournal } from './journal.ts'
import { createOutput } from './output.ts'
import context from './context.ts'
const {
  VERSION,
  MAX_STARTUP_BYTES,
  MAX_REQUEST_BYTES,
  MAX_WORKER_FRAME_BYTES,
  bytes,
  lineReader,
} = wire
import type { ChildProcessWithoutNullStreams } from 'node:child_process'

import type { Socket } from 'node:net'

import type { Grid, Snapshot, Transcript } from '@potty/protocol'

import type { Configuration, Job, JournalEntry, Shell } from './types.ts'

type Spawn = Extract<import('@potty/protocol').Request, { type: 'spawn' }>

type Peer = {
  socket: Socket
  output: ReturnType<typeof createOutput>
  session: Session | null
  ready: boolean
  failed?: boolean
}

type SessionState = {
  id: string
  started: number
  task: boolean
  name: string
  child: ChildProcessWithoutNullStreams
  sequence: number
  latest: Snapshot | null
  /** The controller. Observers are read-only. */
  peer: Peer | null
  observers: Set<Peer>
  /** Null until the worker reports a running shell. */
  pid: number | null
  stderr: string
  shell?: Shell
  stopping?: boolean
  result?: { exitCode: number; signal?: number }
  transcript?: Transcript | null
  termTimer?: NodeJS.Timeout
  killTimer?: NodeJS.Timeout
  closed?: Promise<void>
}

type Session = SessionState & Grid

function validateConfiguration(
  value: Record<string, unknown>,
): asserts value is Record<string, unknown> & Configuration {
  for (const flag of [
    'guarded',
    'persistent',
    'cleanOnly',
    'tasks',
    'journal',
    'standalone',
  ]) {
    if (value[flag] !== undefined && typeof value[flag] !== 'boolean')
      throw Error('Invalid launch configuration')
  }
  if (value.directory !== undefined && typeof value.directory !== 'string')
    throw Error('Invalid launch configuration')
  if (value.sessionLimit !== undefined)
    wire.validateSessionLimit(value.sessionLimit)
  if (value.environment !== undefined)
    context.validateEnvironment(value.environment)
}

// The in-process test harness can supply its worker entry. The CLI and
// private launch configuration always start the packaged native worker.

export async function startManager(
  vault: string,
  runId: string,
  configuration: Configuration = {},
  workerArgs: string[] = [
    fileURLToPath(new URL('./session.mjs', import.meta.url)),
  ],
) {
  const { guarded, directory } = context.validateContext(
    vault,
    runId,
    configuration,
  )
  if (!guarded) context.validateEnvironment(configuration.environment)
  if (guarded && configuration.journal)
    throw new Error('Journal disabled for guarded sessions')
  let { sessionLimit = wire.DEFAULT_SESSION_LIMIT } = configuration
  wire.validateSessionLimit(sessionLimit)
  const configurable = !guarded && configuration.standalone === true
  if (!configurable && sessionLimit !== wire.DEFAULT_SESSION_LIMIT)
    throw Error('Session limit unavailable')
  const journal = configuration.journal ? createJournal(directory) : null

  function commit(session: Session, result?: Partial<JournalEntry>) {
    if (journal && !journal(session, result))
      for (const peer of viewers(session))
        send(peer, {
          type: 'notice',
          sessionId: session.id,
          message: 'Could not save project history',
        })
  }
  const persistent = configuration.persistent === true
  if (guarded && persistent)
    throw new Error('Persistence disabled for guarded sessions')
  const validateFixture = () =>
    context.validateContext(vault, runId, { guarded, directory })
  const ipc = join(directory, 'ipc')
  try {
    mkdirSync(ipc, { mode: 0o700 })
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
  }
  const stat = lstatSync(ipc)
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o777) !== 0o700
  )
    throw new Error('Unsafe socket directory')
  const socketPath = join(ipc, 'sidecar.sock')
  // Never unlink an existing endpoint: it may belong to a live sidecar.
  if (lstatSync(socketPath, { throwIfNoEntry: false }))
    throw new Error('Sidecar endpoint already exists; refusing to remove it')
  const descriptor = join(ipc, 'manager.json')
  let orphaned = false

  let idleTimer: NodeJS.Timeout | undefined
  function checkIdle() {
    if (orphaned && !sessions.size && !peers.size && !stopping && !idleTimer)
      idleTimer = setTimeout(() => void manager.close(), 30000)
  }

  const history: Job[] = []

  const transcripts: Map<string, Transcript> = new Map()

  const sessions: Map<string, Session> = new Map()

  const peers: Set<Peer> = new Set()
  let stopping = false

  let closing: Promise<void> | undefined

  const send: (peer: Peer, message: object) => boolean = (peer, message) =>
    peer.output.send(message)

  function snapshot(peer: Peer) {
    const s = peer.session
    if (s?.latest)
      peer.output.snapshot({
        type: 'snapshot',
        sessionId: s.id,
        sequence: s.sequence,
        snapshot: s.latest,
      })
  }

  function watch(s: Session, attached: boolean) {
    if (
      s.pid &&
      !s.stopping &&
      s.child.stdin.writable &&
      s.child.stdin.writableLength < MAX_REQUEST_BYTES
    )
      s.child.stdin.write(JSON.stringify({ type: 'watch', attached }) + '\n')
  }

  function detach(peer: Peer) {
    if (peer.session?.peer === peer) peer.session.peer = null
    peer.session?.observers.delete(peer)
    if (peer.session && !viewers(peer.session).length)
      watch(peer.session, false)
    peer.session = null
    peer.output.clear()
  }

  function viewers(s: Session) {
    return s.peer ? [s.peer, ...s.observers] : [...s.observers]
  }

  function attach(peer: Peer, s: Session, readOnly: boolean = false) {
    if (!viewers(s).length) watch(s, true)
    peer.session = s
    if (readOnly) s.observers.add(peer)
    else s.peer = peer
    send(peer, {
      readOnly,
      type: 'attached',
      sessionId: s.id,
      pid: s.pid,
      shell: s.shell,
      name: s.name,
    })
    snapshot(peer)
  }

  function stopSession(s: Session) {
    if (!s.stopping) {
      s.stopping = true
      s.child.stdin.end(JSON.stringify({ type: 'close' }) + '\n')
      s.termTimer = setTimeout(() => s.child.kill('SIGTERM'), 1500)
      s.killTimer = setTimeout(() => s.child.kill('SIGKILL'), 3500)
    }
    return s.closed
  }

  function spawnSession(peer: Peer, m: Spawn) {
    validateFixture()
    const profile = m.profile || { mode: guarded ? 'clean' : 'user' }
    if (guarded && profile.mode !== 'clean')
      throw new Error('User shell is disabled in the guarded diagnostic')
    if (configuration.cleanOnly && profile.mode !== 'clean')
      throw new Error('Only clean shells allowed')
    if (m.argv && (guarded || configuration.tasks !== true))
      throw new Error('Task launches unavailable in this manager')
    context.shellFolder(vault, m.folder)
    const id = randomUUID()
    const { receiptId } = m
    if (receiptId) {
      if (!configurable)
        throw Error('Job receipts require a standalone project')
      reserveJob(directory, receiptId, id)
    }
    const child = spawn(process.execPath, workerArgs, {
      cwd: vault,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: join(directory, 'home'),
        TMPDIR: join(directory, 'tmp'),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    const s: Session = {
      id,
      started: Date.now(),
      task: !!m.argv,
      name:
        m.name?.trim() ||
        m.folder
          ?.split('/')
          .at(-1)
          ?.replace(/[\x00-\x1f\x7f]/g, '')
          .slice(0, 64)
          .trim() ||
        'Shell ' + id.slice(0, 5),
      child,
      cols: m.cols,
      rows: m.rows,
      sequence: 0,
      latest: null,
      peer,
      observers: new Set(),
      pid: null,
      stderr: '',
    }
    sessions.set(id, s)
    peer.session = s
    child.stderr.on('data', (chunk) => {
      s.stderr = (s.stderr + chunk).slice(-4096)
    })
    child.on('error', (e) => {
      s.stderr = e.message
    })
    child.stdin.on('error', () => stopSession(s))
    const startup = setTimeout(() => stopSession(s), 5000)
    s.closed = new Promise((resolve) =>
      child.once('close', async (code) => {
        clearTimeout(startup)
        clearTimeout(s.termTimer)
        clearTimeout(s.killTimer)
        sessions.delete(id)
        if (s.pid) {
          const exit = code === 0 && s.result
          commit(s, {
            ended: Date.now(),
            exitCode: exit ? exit.exitCode : code || 1,
            signal: exit ? exit.signal : undefined,
          })
        }
        if (s.pid && s.task) {
          const result = code === 0 && s.result
          // Worker failure gives no reliable task outcome. In that case the
          // reservation stays unknown, even when the worker itself exited.
          if (receiptId && result) {
            try {
              finishJob(directory, receiptId, id, result)
            } catch {
              for (const peer of viewers(s))
                send(peer, {
                  type: 'notice',
                  sessionId: id,
                  message: 'Could not save final job receipt',
                })
            }
          }
          if (result && s.transcript) transcripts.set(id, s.transcript)
          history.unshift({
            ...(transcripts.has(id) ? { captured: true } : {}),
            id,
            name: s.name,
            started: s.started,
            ended: Date.now(),
            exitCode: result ? result.exitCode : code || 1,
            signal: result ? result.signal : undefined,
          })
          if (history.length > 32) transcripts.delete((history.pop() as Job).id)
        }
        checkIdle()
        await Promise.all(
          viewers(s).map(async (peer) => {
            s.stopping = true
            const exit = code === 0 ? s.result : undefined
            await peer.output.finish(
              s.pid
                ? {
                    type: 'exit',
                    sessionId: id,
                    exitCode: exit ? exit.exitCode : code || 1,
                    signal: exit?.signal,
                    message:
                      s.stderr.trim() || (exit ? '' : 'Session worker failed'),
                  }
                : {
                    type: 'error',
                    code: 'SPAWN_FAILED',
                    message: s.stderr.trim() || 'Shell failed to start',
                  },
            )
            if (peer.session === s) detach(peer)
          }),
        )
        resolve()
      }),
    )
    const pictures = wire.imageReader()
    const reader = lineReader(MAX_WORKER_FRAME_BYTES, (message) => {
      if (!wire.isRecord(message)) throw Error('Invalid worker message')
      if (
        message.type === 'ready' &&
        !s.pid &&
        message.version === 1 &&
        wire.integer(message.pid) &&
        (message.shell === undefined || context.isShell(message.shell))
      ) {
        s.pid = message.pid
        s.shell = message.shell
        clearTimeout(startup)
        if (s.peer) attach(s.peer, s)
        else watch(s, false)
        commit(s)
      } else if (
        message.type === 'notice' &&
        s.pid &&
        typeof message.message === 'string'
      ) {
        if (s.peer)
          send(s.peer, {
            type: 'notice',
            sessionId: s.id,
            message: message.message,
          })
      } else if (message.type === 'pixels' && s.pid) {
        pictures.add(message.tile)
      } else if (message.type === 'snapshot' && s.pid) {
        pictures.restore(message.snapshot)
        wire.validateSnapshot(message.snapshot)
        s.latest = message.snapshot
        s.sequence++
        for (const peer of viewers(s)) snapshot(peer)
      } else if (
        message.type === 'exit' &&
        s.pid &&
        !s.result &&
        wire.integer(message.exitCode) &&
        message.exitCode >= 0 &&
        message.exitCode <= 255 &&
        (message.signal == null || wire.integer(message.signal))
      ) {
        if (m.capture === true) {
          wire.validateTranscript(message.transcript)
          s.transcript = message.transcript
        }
        s.result = {
          exitCode: message.exitCode,
          signal: message.signal ?? undefined,
        }
        s.stopping = true
      } else throw new Error('Invalid worker message')
    })
    child.stdout.on('data', (chunk) => {
      try {
        reader.write(chunk)
      } catch (e) {
        s.stderr = e.message
        void stopSession(s)
      }
    })
    child.stdin.write(
      JSON.stringify({
        type: 'hello',
        version: 1,
        vault,
        runId,
        cols: m.cols,
        rows: m.rows,
        guarded,
        directory,
        profile,
        folder: m.folder,
        argv: m.argv,
        capture: m.capture,
        scrollback: m.scrollback,
        ...(profile.mode === 'user'
          ? { environment: configuration.environment }
          : {}),
      }) + '\n',
    )
  }
  const server = createServer((socket) => {
    if (stopping || peers.size >= 8) return socket.destroy()

    const peer: Peer = {
      socket,
      output: createOutput(socket),
      session: null,
      ready: false,
    }
    clearTimeout(idleTimer)
    idleTimer = undefined
    peers.add(peer)
    const timeout = setTimeout(() => socket.destroy(), 5000)
    socket.on('error', () => {})
    socket.on('close', () => {
      clearTimeout(timeout)
      detach(peer)
      peers.delete(peer)
      checkIdle()
    })

    function fail(message: string, code: string = 'INVALID_REQUEST') {
      if (peer.failed) return false
      peer.failed = true
      send(peer, { type: 'error', code, message })
      socket.end()
      socket.setTimeout(500, () => socket.destroy())
      detach(peer)
      return false
    }
    const reader = lineReader(MAX_REQUEST_BYTES, (m) => {
      if (stopping || peer.failed || socket.destroyed) return false
      wire.validateRequest(m)
      if (!peer.ready) {
        if (m.type !== 'hello' || m.version !== VERSION)
          return fail('Incompatible protocol', 'INCOMPATIBLE')
        if (m.vault !== vault || m.runId !== runId)
          return fail('Wrong fixture identity', 'WRONG_FIXTURE')
        peer.ready = true
        clearTimeout(timeout)
        send(peer, { type: 'ready', version: VERSION })
      } else if (m.type === 'shutdown') {
        if (guarded || peer.session) return fail('Shutdown unavailable')
        void manager.close(peer)
        return false
      } else if (m.type === 'transcript') {
        if (guarded || configuration.tasks !== true || peer.session)
          return fail('Transcript unavailable')
        send(peer, {
          type: 'transcript',
          sessionId: m.sessionId,
          transcript: transcripts.get(m.sessionId) ?? null,
        })
      } else if (m.type === 'setSessionLimit') {
        if (!configurable || peer.session)
          return fail('Session limit unavailable')
        sessionLimit = m.limit
        send(peer, { type: 'sessionLimit', limit: sessionLimit })
      } else if (m.type === 'list') {
        send(peer, {
          type: 'sessions',
          sessionLimit,
          history,
          sessions: [...sessions.values()].map((s) => ({
            id: s.id,
            pid: s.pid,
            cols: s.cols,
            rows: s.rows,
            attached: !!s.peer,
            task: s.task,
            started: s.started,
            observers: s.observers.size,
            shell: s.shell,
            name: s.name,
          })),
        })
      } else if (m.type === 'detach') {
        if (!peer.session) return fail('No attached session', 'NO_SESSION')
        const sessionId = peer.session.id
        detach(peer)
        send(peer, { type: 'detached', sessionId })
      } else if (
        m.type === 'spawn' ||
        m.type === 'attach' ||
        m.type === 'observe'
      ) {
        if (peer.session) return fail('Already attached', 'BUSY')
        if (m.type === 'spawn') {
          if (sessions.size >= sessionLimit)
            return fail('Session limit reached', 'LIMIT')
          spawnSession(peer, m)
        } else {
          const s = sessions.get(m.sessionId)
          if (!s || !s.pid || s.stopping)
            return fail('Session unavailable', 'NO_SESSION')
          if (s.peer && m.type !== 'observe')
            return fail('Session already controlled', 'BUSY')
          attach(peer, s, m.type === 'observe')
        }
      } else {
        const s = peer.session
        if (!s || !s.pid) return fail('No attached session', 'NO_SESSION')
        if (s.peer !== peer) return fail('Observer is read-only', 'READ_ONLY')
        if (
          [
            'input',
            'resize',
            'key',
            'mouse',
            'paste',
            'focus',
            'scroll',
          ].includes(m.type)
        ) {
          // Input can cross the worker's exit in transit. Keep the controller
          // attached until close delivers the final snapshot and exit code.
          if (s.stopping) return
          if (
            s.child.stdin.writableLength + bytes(JSON.stringify(m)) >
            MAX_REQUEST_BYTES
          )
            return fail('Input queue limit exceeded', 'LIMIT')
          if (m.type === 'resize') {
            s.cols = m.cols
            s.rows = m.rows
          }
          s.child.stdin.write(JSON.stringify(m) + '\n')
        } else if (s.stopping) return fail('No attached session', 'NO_SESSION')
        else if (m.type === 'rename') s.name = m.name.trim()
        else if (m.type === 'kill') void stopSession(s)
        else return fail('Unexpected request')
      }
    })
    socket.on('data', (chunk: Buffer) => {
      if (peer.failed) return
      try {
        reader.write(chunk)
      } catch (e) {
        fail(e.message)
      }
    })
  })
  await (new Promise((resolve, reject) => {
    server.once('error', reject)
    const shorter = relative(process.cwd(), socketPath)
    server.listen(
      shorter.length < socketPath.length ? shorter : socketPath,
      resolve,
    )
  }) as Promise<void>)
  try {
    chmodSync(socketPath, 0o600)
    if (!guarded)
      writeFileSync(
        descriptor,
        JSON.stringify({
          version: VERSION,
          runId,
          pid: process.pid,
          persistent,
          cleanOnly: configuration.cleanOnly === true,
        }),
        { flag: 'wx', mode: 0o600 },
      )
  } catch (error) {
    server.close()
    throw error
  }
  const manager = {
    socketPath,
    parentGone() {
      if (!persistent) return manager.close()
      orphaned = true
      checkIdle()
    },

    close(requester?: Peer): Promise<void> {
      if (closing) return closing
      stopping = true
      closing = (async () => {
        clearTimeout(idleTimer)
        for (const p of peers) if (p !== requester) p.socket.destroy()
        await Promise.all([...sessions.values()].map(stopSession))
        if (!guarded) {
          try {
            const info = JSON.parse(readFileSync(descriptor, 'utf8'))
            if (info.runId === runId && info.pid === process.pid)
              unlinkSync(descriptor)
          } catch {} // Leave an unknown descriptor untouched.
        }
        if (requester) {
          requester.socket.setTimeout(500, () => requester.socket.destroy())
          requester.socket.end(JSON.stringify({ type: 'stopped' }) + '\n')
        }
        await new Promise((resolve) => server.close(resolve))
      })()
      return closing
    },
  }
  return manager
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    if (
      ![4, 5].includes(process.argv.length) ||
      (process.argv.length === 5 && process.argv[4] !== '--configured')
    )
      throw new Error('Usage: manager.mjs <vault> <run-id> [--configured]')

    let configuration: Configuration = {}
    if (process.argv[4] === '--configured') {
      configuration = await new Promise((resolve, reject) => {
        // Every outcome detaches the reader so a failed launch cannot keep the process alive.

        const settle: (error: Error | null, message?: Configuration) => void = (
          error,
          message,
        ) => {
          clearTimeout(timer)
          process.stdin.off('data', onData)
          process.stdin.off('end', onEnd)
          process.stdin.pause()
          if (error) reject(error)
          else if (
            !message ||
            typeof message !== 'object' ||
            Array.isArray(message)
          )
            reject(new Error('Invalid launch configuration'))
          else resolve(message)
        }
        const timer = setTimeout(
          () => settle(new Error('Launch configuration timed out')),
          5000,
        )
        const onEnd = () => settle(new Error('Missing launch configuration'))
        const reader = lineReader(MAX_STARTUP_BYTES, (message) => {
          if (!wire.isRecord(message))
            throw Error('Invalid launch configuration')
          validateConfiguration(message)
          settle(null, message)
          return false
        })

        function onData(chunk: Buffer) {
          try {
            reader.write(chunk)
          } catch (e) {
            settle(e)
          }
        }
        process.stdin.on('data', onData)
        process.stdin.once('end', onEnd)
      })
    }
    const manager = await startManager(
      process.argv[2] as string,
      process.argv[3] as string,
      configuration,
    )
    const stop = () => {
      void manager.close().then(() => process.exit(0))
    }
    process.stdin.on('end', () => void manager.parentGone())
    process.stdin.on('error', () => void manager.parentGone())
    process.stdin.resume()
    process.stdin.unref?.()
    if (process.stdin.readableEnded) void manager.parentGone()
    process.on('SIGTERM', stop)
    process.on('SIGINT', stop)
    console.log(
      JSON.stringify({
        type: 'listening',
        version: VERSION,
        socketPath: manager.socketPath,
      }),
    )
  } catch (e) {
    console.error(e.message)
    process.stdin.destroy()
    process.exit(1)
  }
}
