// Development-only Unix broker. Each session owns the existing PTY/engine worker.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import wire from '../protocol/wire.cjs'
import { createOutput } from './output.mjs'
const {
  VERSION,
  MAX_REQUEST_BYTES,
  MAX_FRAME_BYTES,
  bytes,
  validateRequest,
  validateSnapshot,
  lineReader,
} = wire

export async function startManager(vault, runId) {
  const directory = dirname(vault)
  function validateFixture() {
    if (realpathSync(vault) !== vault || realpathSync(directory) !== directory)
      throw new Error('Wrong vault path')
    const marker = join(vault, '.potty-fixture.json')
    if (!lstatSync(marker).isFile()) throw new Error('Invalid fixture marker')
    const fixture = JSON.parse(readFileSync(marker, 'utf8'))
    if (fixture.schemaVersion !== 1 || fixture.runId !== runId)
      throw new Error('Wrong fixture identity')
    for (const name of ['home', 'tmp', 'config', 'cache', 'state', 'data'])
      if (realpathSync(join(directory, name)) !== join(directory, name))
        throw new Error('Unsafe environment path')
  }
  validateFixture()
  const ipc = join(directory, 'ipc')
  try {
    mkdirSync(ipc, { mode: 0o700 })
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
  }
  const stat = lstatSync(ipc)
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid() ||
    (stat.mode & 0o777) !== 0o700
  )
    throw new Error('Unsafe socket directory')
  const socketPath = join(ipc, 'sidecar.sock')
  // Never unlink an existing endpoint: it may belong to a live sidecar.
  if (lstatSync(socketPath, { throwIfNoEntry: false }))
    throw new Error('Sidecar endpoint already exists; refusing to remove it')
  const sessions = new Map(),
    peers = new Set()
  let stopping = false,
    closing

  const send = (peer, message) => peer.output.send(message)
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
  function detach(peer) {
    if (peer.session) peer.session.peer = null
    peer.session = null
    peer.output.clear()
  }
  function attach(peer, s) {
    peer.session = s
    s.peer = peer
    send(peer, { type: 'attached', sessionId: s.id, pid: s.pid })
    snapshot(peer)
  }
  function stopSession(s) {
    if (!s.stopping) {
      s.stopping = true
      s.child.stdin.end(JSON.stringify({ type: 'close' }) + '\n')
      s.termTimer = setTimeout(() => s.child.kill('SIGTERM'), 1500)
      s.killTimer = setTimeout(() => s.child.kill('SIGKILL'), 3500)
    }
    return s.closed
  }
  function spawnSession(peer, m) {
    validateFixture()
    const id = randomUUID()
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL('./session.mjs', import.meta.url))],
      {
        cwd: vault,
        env: {
          PATH: '/usr/bin:/bin',
          HOME: join(directory, 'home'),
          TMPDIR: join(directory, 'tmp'),
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    )
    const s = {
      id,
      child,
      cols: m.cols,
      rows: m.rows,
      sequence: 0,
      latest: null,
      peer,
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
        if (s.peer) {
          const peer = s.peer
          s.stopping = true
          await peer.output.finish({
            type: 'exit',
            sessionId: id,
            exitCode: code ?? 1,
            message: s.stderr.trim(),
          })
          if (peer.session === s) detach(peer)
        }
        resolve()
      }),
    )
    const reader = lineReader(MAX_FRAME_BYTES, (message) => {
      if (
        message.type === 'ready' &&
        !s.pid &&
        message.version === 1 &&
        Number.isInteger(message.pid)
      ) {
        s.pid = message.pid
        clearTimeout(startup)
        if (s.peer) attach(s.peer, s)
      } else if (message.type === 'snapshot' && s.pid) {
        validateSnapshot(message.snapshot)
        s.latest = message.snapshot
        s.sequence++
        if (s.peer) snapshot(s.peer)
      } else if (message.type !== 'exit')
        throw new Error('Invalid worker message')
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
      }) + '\n',
    )
  }
  const server = createServer((socket) => {
    if (stopping || peers.size >= 8) return socket.destroy()
    const peer = {
      socket,
      output: createOutput(socket),
      session: null,
      ready: false,
    }
    peers.add(peer)
    const timeout = setTimeout(() => socket.destroy(), 5000)
    socket.on('error', () => {})
    socket.on('close', () => {
      clearTimeout(timeout)
      detach(peer)
      peers.delete(peer)
    })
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
      validateRequest(m)
      if (!peer.ready) {
        if (m.type !== 'hello' || m.version !== VERSION)
          return fail('Incompatible protocol', 'INCOMPATIBLE')
        if (m.vault !== vault || m.runId !== runId)
          return fail('Wrong fixture identity', 'WRONG_FIXTURE')
        peer.ready = true
        clearTimeout(timeout)
        send(peer, { type: 'ready', version: VERSION })
      } else if (m.type === 'list') {
        send(peer, {
          type: 'sessions',
          sessions: [...sessions.values()].map((s) => ({
            id: s.id,
            pid: s.pid,
            cols: s.cols,
            rows: s.rows,
            attached: !!s.peer,
          })),
        })
      } else if (m.type === 'detach') {
        if (!peer.session) return fail('No attached session', 'NO_SESSION')
        const sessionId = peer.session.id
        detach(peer)
        send(peer, { type: 'detached', sessionId })
      } else if (m.type === 'spawn' || m.type === 'attach') {
        if (peer.session) return fail('Already attached', 'BUSY')
        if (m.type === 'spawn') {
          if (sessions.size >= 4) return fail('Session limit reached', 'LIMIT')
          spawnSession(peer, m)
        } else {
          const s = sessions.get(m.sessionId)
          if (!s || !s.pid || s.stopping)
            return fail('Session unavailable', 'NO_SESSION')
          if (s.peer) return fail('Session already controlled', 'BUSY')
          attach(peer, s)
        }
      } else {
        const s = peer.session
        if (!s || !s.pid || s.stopping)
          return fail('No attached session', 'NO_SESSION')
        if (m.type === 'kill') void stopSession(s)
        else if (m.type === 'input' || m.type === 'resize') {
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
        } else return fail('Unexpected request')
      }
    })
    socket.on('data', (chunk) => {
      if (peer.failed) return
      try {
        reader.write(chunk)
      } catch (e) {
        fail(e.message)
      }
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    const shorter = relative(process.cwd(), socketPath)
    server.listen(
      shorter.length < socketPath.length ? shorter : socketPath,
      resolve,
    )
  })
  chmodSync(socketPath, 0o600)
  return {
    socketPath,
    close() {
      if (closing) return closing
      stopping = true
      closing = (async () => {
        for (const p of peers) p.socket.destroy()
        await Promise.all([...sessions.values()].map(stopSession))
        await new Promise((resolve) => server.close(resolve))
      })()
      return closing
    },
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    if (process.argv.length !== 4)
      throw new Error('Usage: manager.mjs <synthetic-vault> <fixture-id>')
    const manager = await startManager(process.argv[2], process.argv[3])
    const stop = () => {
      void manager.close().then(() => process.exit(0))
    }
    process.stdin.resume()
    process.stdin.on('end', stop)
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
    process.exitCode = 1
  }
}
