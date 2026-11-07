const { spawn } = require('node:child_process')
const { realpathSync } = require('node:fs')
const { join } = require('node:path')
function startSession(binding, actualVault, onMessage) {
  require(binding.plugin + '/diagnostic.cjs').validateVault(
    binding,
    actualVault,
  )
  const executable = join(binding.plugin, 'bundle/runtime/node')
  const script = join(binding.plugin, 'bundle/session.mjs')
  for (const path of [binding.plugin, executable, script])
    if (realpathSync(path) !== path) throw new Error('Unsafe terminal path')
  const child = spawn(executable, [script], {
    cwd: actualVault,
    env: {
      PATH: '/usr/bin:/bin',
      HOME: join(binding.directory, 'home'),
      TMPDIR: join(binding.directory, 'tmp'),
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let buffer = '',
    stderr = '',
    closing = false,
    ended = false,
    termTimer,
    killTimer,
    ready = false
  const handshake = setTimeout(() => {
    onMessage({ type: 'error', message: 'Sidecar startup timed out' })
    close()
  }, 5000)
  const closed = new Promise((resolve) =>
    child.once('close', (code, signal) => {
      ended = true
      clearTimeout(handshake)
      clearTimeout(termTimer)
      clearTimeout(killTimer)
      onMessage({ type: 'closed', code, signal, message: stderr.trim() })
      resolve()
    }),
  )
  child.on('error', (error) =>
    onMessage({ type: 'error', message: error.message }),
  )
  child.stdin.on('error', () => close())
  child.stderr.on('data', (data) => {
    stderr = (stderr + data).slice(-4096)
  })
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (data) => {
    buffer += data
    if (buffer.length > 4 * 1024 * 1024) {
      onMessage({ type: 'error', message: 'Snapshot size limit exceeded' })
      close()
      return
    }
    let end
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      try {
        const m = JSON.parse(line)
        if (m.type === 'ready') {
          if (m.version !== 1) throw new Error('Incompatible sidecar')
          ready = true
          clearTimeout(handshake)
        } else if (!ready || !['snapshot', 'exit'].includes(m.type))
          throw new Error('Invalid sidecar message')
        if (
          m.type === 'snapshot' &&
          (!Number.isInteger(m.snapshot?.cols) ||
            m.snapshot.cols < 2 ||
            m.snapshot.cols > 240 ||
            !Number.isInteger(m.snapshot.rows) ||
            m.snapshot.rows < 2 ||
            m.snapshot.rows > 100 ||
            !Array.isArray(m.snapshot.cells) ||
            m.snapshot.cells.length > 24000)
        )
          throw new Error('Invalid snapshot')
        onMessage(m)
      } catch (error) {
        onMessage({ type: 'error', message: error.message })
        close()
        return
      }
    }
  })
  function send(message) {
    if (closing || ended) return false
    if (child.stdin.writableLength > 65536) {
      onMessage({ type: 'error', message: 'Input queue limit exceeded' })
      close()
      return false
    }
    return child.stdin.write(JSON.stringify(message) + '\n')
  }
  function close() {
    if (closing || ended) return closed
    closing = true
    clearTimeout(handshake)
    child.stdin.end(JSON.stringify({ type: 'close' }) + '\n')
    termTimer = setTimeout(() => child.kill('SIGTERM'), 1500)
    killTimer = setTimeout(() => child.kill('SIGKILL'), 3500)
    return closed
  }
  send({
    type: 'hello',
    version: 1,
    vault: actualVault,
    runId: binding.runId,
    cols: 80,
    rows: 24,
  })
  return { send, close, pid: child.pid, closed }
}
module.exports = { startSession }
