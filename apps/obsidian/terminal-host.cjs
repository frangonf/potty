const { spawn } = require('node:child_process')
const { createConnection } = require('node:net')
const { lstatSync, realpathSync } = require('node:fs')
const { join, relative } = require('node:path')

// One plugin-owned manager, independent of pane lifetime. Not an app-persistent service.
function createSessionManager(binding, actualVault) {
  const validate = () =>
    require(binding.plugin + '/diagnostic.cjs').validateVault(
      binding,
      actualVault,
    )
  validate()
  const executable = join(binding.plugin, 'bundle/runtime/node')
  const script = join(binding.plugin, 'bundle/sidecar/manager.mjs')
  const protocol = join(binding.plugin, 'bundle/protocol/wire.cjs')
  for (const path of [binding.plugin, executable, script, protocol])
    if (realpathSync(path) !== path) throw new Error('Unsafe terminal path')
  const {
    VERSION,
    MAX_FRAME_BYTES,
    MAX_REQUEST_BYTES,
    bytes,
    validateRequest,
    validateSnapshot,
    lineReader,
  } = require(protocol)
  const socketPath = join(binding.directory, 'ipc/sidecar.sock')
  const child = spawn(executable, [script, actualVault, binding.runId], {
    cwd: binding.directory,
    env: {
      PATH: '/usr/bin:/bin',
      HOME: join(binding.directory, 'home'),
      TMPDIR: join(binding.directory, 'tmp'),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stopping = false,
    ended = false,
    stderr = '',
    termTimer,
    killTimer,
    resolveReady,
    rejectReady
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve
    rejectReady = reject
  })
  // A plugin can unload before opening a pane.
  void ready.catch(() => {})
  const startup = setTimeout(() => {
    rejectReady(new Error('Sidecar startup timed out'))
    void close()
  }, 5000)
  const closed = new Promise((resolve) =>
    child.once('close', () => {
      ended = true
      clearTimeout(startup)
      clearTimeout(termTimer)
      clearTimeout(killTimer)
      rejectReady(new Error(stderr.trim() || 'Sidecar closed'))
      resolve()
    }),
  )
  child.on('error', rejectReady)
  child.stdin.on('error', () => {
    void close()
  })
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + chunk).slice(-4096)
  })
  const reader = lineReader(MAX_REQUEST_BYTES, (m) => {
    if (
      m?.type !== 'listening' ||
      m.version !== VERSION ||
      m.socketPath !== socketPath
    )
      throw new Error('Invalid sidecar startup')
    clearTimeout(startup)
    resolveReady()
  })
  child.stdout.on('data', (chunk) => {
    try {
      reader.write(chunk)
    } catch (e) {
      rejectReady(e)
      void close()
    }
  })
  function close() {
    if (stopping || ended) return closed
    stopping = true
    clearTimeout(startup)
    rejectReady(new Error('Sidecar stopped'))
    child.stdin.end()
    termTimer = setTimeout(() => child.kill('SIGTERM'), 4500)
    killTimer = setTimeout(() => child.kill('SIGKILL'), 6500)
    return closed
  }
  async function open(onMessage, sessionId) {
    validate()
    await ready
    if (stopping || ended) throw new Error('Sidecar stopped')
    for (const [path, mode, kind] of [
      [join(binding.directory, 'ipc'), 0o700, 'isDirectory'],
      [socketPath, 0o600, 'isSocket'],
    ]) {
      const stat = lstatSync(path)
      if (
        !stat[kind]() ||
        stat.uid !== process.getuid() ||
        (stat.mode & 0o777) !== mode
      )
        throw new Error('Unsafe sidecar endpoint')
    }
    const shorter = relative(process.cwd(), socketPath)
    const socket = createConnection(
      shorter.length < socketPath.length ? shorter : socketPath,
    )
    let attached = false,
      id,
      pid,
      finishing = false
    let resolveOpen, rejectOpen
    const opened = new Promise((resolve, reject) => {
      resolveOpen = resolve
      rejectOpen = reject
    })
    const timeout = setTimeout(
      () => fail(new Error('Session handshake timed out')),
      5000,
    )
    const connectionClosed = new Promise((resolve) =>
      socket.once('close', () => {
        clearTimeout(timeout)
        rejectOpen(new Error('Session connection closed'))
        onMessage({ type: 'closed' })
        resolve()
      }),
    )
    function fail(error) {
      if (finishing) return
      finishing = true
      rejectOpen(error)
      onMessage({ type: 'error', message: error.message, code: error.code })
      socket.destroy()
    }
    function send(message) {
      if (finishing || socket.destroyed) return false
      try {
        validateRequest(message)
        const frame = JSON.stringify(message) + '\n'
        if (socket.writableLength + bytes(frame) > MAX_REQUEST_BYTES)
          throw new Error('Input queue limit exceeded')
        return socket.write(frame)
      } catch (e) {
        fail(e)
        return false
      }
    }
    const connection = {
      get id() {
        return id
      },
      get pid() {
        return pid
      },
      send,
      closed: connectionClosed,
      detach() {
        if (!finishing && !socket.destroyed) {
          send({ type: 'detach' })
          finishing = true
          socket.end()
          socket.setTimeout(1000, () => socket.destroy())
        }
        return connectionClosed
      },
    }
    const messages = lineReader(MAX_FRAME_BYTES, (m) => {
      if (m?.type === 'error') {
        const error = new Error(m.message)
        error.code = m.code
        fail(error)
        return false
      }
      if (!attached && m?.type === 'ready' && m.version === VERSION) {
        send(
          sessionId
            ? { type: 'attach', sessionId }
            : { type: 'spawn', cols: 80, rows: 24 },
        )
      } else if (
        !attached &&
        m?.type === 'attached' &&
        typeof m.sessionId === 'string' &&
        Number.isInteger(m.pid)
      ) {
        attached = true
        id = m.sessionId
        pid = m.pid
        clearTimeout(timeout)
        onMessage({ type: 'ready', version: VERSION, sessionId: id, pid })
        resolveOpen(connection)
      } else if (
        attached &&
        ['snapshot', 'exit', 'detached'].includes(m?.type) &&
        m.sessionId === id
      ) {
        if (m.type === 'snapshot') {
          if (!Number.isSafeInteger(m.sequence) || m.sequence < 1)
            throw new Error('Invalid snapshot sequence')
          validateSnapshot(m.snapshot)
        }
        onMessage(m)
      } else throw new Error('Invalid sidecar message')
    })
    socket.on('connect', () =>
      send({
        type: 'hello',
        version: VERSION,
        vault: actualVault,
        runId: binding.runId,
      }),
    )
    socket.on('data', (chunk) => {
      try {
        messages.write(chunk)
      } catch (e) {
        fail(e)
      }
    })
    socket.on('error', fail)
    return opened
  }
  return { open, close, pid: child.pid, closed }
}
module.exports = { createSessionManager }
