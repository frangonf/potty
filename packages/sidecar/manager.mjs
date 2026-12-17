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
import wire from '../protocol/wire.cjs'
import { createJournal } from './journal.mjs'
import { createOutput } from './output.mjs'
import context from './context.cjs'
const {
  VERSION,
  MAX_STARTUP_BYTES,
  MAX_REQUEST_BYTES,
  MAX_WORKER_FRAME_BYTES,
  bytes,
  lineReader,
} = wire
/** @import { ChildProcessWithoutNullStreams } from 'node:child_process' */
/** @import { Socket } from 'node:net' */
/** @import { Grid, Snapshot, Transcript } from '@potty/protocol' */
/** @import { Configuration, Job, JournalEntry, Shell } from './src/types.ts' */
/** @typedef {Extract<import('@potty/protocol').Request, { type: 'spawn' }>} Spawn */
/**
 * @typedef {object} Peer One connected client.
 * @property {Socket} socket
 * @property {ReturnType<typeof createOutput>} output
 * @property {Session | null} session
 * @property {boolean} ready
 * @property {boolean} [failed]
 */
/**
 * @typedef {object} SessionState
 * @property {string} id
 * @property {number} started
 * @property {boolean} task
 * @property {string} name
 * @property {ChildProcessWithoutNullStreams} child
 * @property {number} sequence
 * @property {Snapshot | null} latest
 * @property {Peer | null} peer The controller. Observers are read-only.
 * @property {Set<Peer>} observers
 * @property {number | null} pid Null until the worker reports a running shell.
 * @property {string} stderr
 * @property {Shell} [shell]
 * @property {boolean} [stopping]
 * @property {{ exitCode: number, signal?: number }} [result]
 * @property {Transcript | null} [transcript]
 * @property {NodeJS.Timeout} [termTimer]
 * @property {NodeJS.Timeout} [killTimer]
 * @property {Promise<void>} [closed]
 */
/** @typedef {SessionState & Grid} Session */

// The in-process test harness can supply its worker entry. The CLI and
// private launch configuration always start the packaged native worker.
/**
 * @param {string} vault
 * @param {string} runId
 * @param {Configuration} [configuration]
 * @param {string[]} [workerArgs]
 */
export async function startManager(
  vault,
  runId,
  configuration = {},
  workerArgs = [fileURLToPath(new URL('./session.mjs', import.meta.url))],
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
  /**
   * @param {Session} session
   * @param {Partial<JournalEntry>} [result]
   */
  function commit(session, result) {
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
  /** @type {NodeJS.Timeout | undefined} */
  let idleTimer
  function checkIdle() {
    if (orphaned && !sessions.size && !peers.size && !stopping && !idleTimer)
      idleTimer = setTimeout(() => void manager.close(), 30000)
  }
  /** @type {Job[]} */
  const history = []
  /** @type {Map<string, Transcript>} */
  const transcripts = new Map()
  /** @type {Map<string, Session>} */
  const sessions = new Map()
  /** @type {Set<Peer>} */
  const peers = new Set()
  let stopping = false
  /** @type {Promise<void> | undefined} */
  let closing

  /** @type {(peer: Peer, message: object) => boolean} */
  const send = (peer, message) => peer.output.send(message)
  /** @param {Peer} peer */
  function snapshot(peer) {
    const s = peer.session
    if (s?.latest)
      peer.output.snapshot({
        type: 'snapshot',
        sessionId: s.id,
        sequence: s.sequence,
        snapshot: s.latest,
      })
  }
  /** @param {Peer} peer */
  function detach(peer) {
    if (peer.session?.peer === peer) peer.session.peer = null
    peer.session?.observers.delete(peer)
    peer.session = null
    peer.output.clear()
  }
  /** @param {Session} s */
  function viewers(s) {
    return s.peer ? [s.peer, ...s.observers] : [...s.observers]
  }
  /**
   * @param {Peer} peer
   * @param {Session} s
   * @param {boolean} [readOnly]
   */
  function attach(peer, s, readOnly = false) {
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
  /** @param {Session} s */
  function stopSession(s) {
    if (!s.stopping) {
      s.stopping = true
      s.child.stdin.end(JSON.stringify({ type: 'close' }) + '\n')
      s.termTimer = setTimeout(() => s.child.kill('SIGTERM'), 1500)
      s.killTimer = setTimeout(() => s.child.kill('SIGKILL'), 3500)
    }
    return s.closed
  }
  /**
   * @param {Peer} peer
   * @param {Spawn} m
   */
  function spawnSession(peer, m) {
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
    const child = spawn(process.execPath, workerArgs, {
      cwd: vault,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: join(directory, 'home'),
        TMPDIR: join(directory, 'tmp'),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    /** @type {Session} */
    const s = {
      id,
      started: Date.now(),
      task: !!m.argv,
      name:
        m.name?.trim() ||
        m.folder
          ?.split('/')
          .at(-1)
          ?.replace(/[\x00-\x1f\x7f]/g, '')
          .slice(0, 64) ||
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
          if (history.length > 32)
            transcripts.delete(/** @type {Job} */ (history.pop()).id)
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
    const reader = lineReader(MAX_WORKER_FRAME_BYTES, (message) => {
      if (
        message.type === 'ready' &&
        !s.pid &&
        message.version === 1 &&
        Number.isInteger(message.pid)
      ) {
        s.pid = message.pid
        s.shell = message.shell
        clearTimeout(startup)
        if (s.peer) attach(s.peer, s)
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
      } else if (message.type === 'snapshot' && s.pid) {
        wire.validateSnapshot(message.snapshot)
        s.latest = message.snapshot
        s.sequence++
        for (const peer of viewers(s)) snapshot(peer)
      } else if (
        message.type === 'exit' &&
        s.pid &&
        !s.result &&
        Number.isInteger(message.exitCode) &&
        message.exitCode >= 0 &&
        message.exitCode <= 255 &&
        (message.signal == null || Number.isInteger(message.signal))
      ) {
        if (m.capture === true) {
          wire.validateTranscript(message.transcript)
          s.transcript = message.transcript
        }
        s.result = { exitCode: message.exitCode, signal: message.signal }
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
    /** @type {Peer} */
    const peer = {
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
    /**
     * @param {string} message
     * @param {string} [code]
     */
    function fail(message, code = 'INVALID_REQUEST') {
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
    socket.on('data', (/** @type {Buffer} */ chunk) => {
      if (peer.failed) return
      try {
        reader.write(chunk)
      } catch (e) {
        fail(e.message)
      }
    })
  })
  await /** @type {Promise<void>} */ (
    new Promise((resolve, reject) => {
      server.once('error', reject)
      const shorter = relative(process.cwd(), socketPath)
      server.listen(
        shorter.length < socketPath.length ? shorter : socketPath,
        resolve,
      )
    })
  )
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
    /**
     * @param {Peer} [requester]
     * @returns {Promise<void>}
     */
    close(requester) {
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
    /** @type {Configuration} */
    let configuration = {}
    if (process.argv[4] === '--configured') {
      configuration = await new Promise((resolve, reject) => {
        // Every outcome detaches the reader so a failed launch cannot keep the process alive.
        /** @type {(error: Error | null, message?: Configuration) => void} */
        const settle = (error, message) => {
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
          settle(null, message)
          return false
        })
        /** @param {Buffer} chunk */
        function onData(chunk) {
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
      /** @type {string} */ (process.argv[2]),
      /** @type {string} */ (process.argv[3]),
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
