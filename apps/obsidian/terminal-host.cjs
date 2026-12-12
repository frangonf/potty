const { spawn } = require('node:child_process')
const { createConnection } = require('node:net')
const { lstatSync, realpathSync, mkdirSync } = require('node:fs')
const { randomUUID, createHash } = require('node:crypto')
const {
  join,
  relative,
  isAbsolute,
  sep,
  dirname,
  basename,
} = require('node:path')

// Per-user state, following XDG on every platform. Never inside the vault, where sync services would see it.
// A relative XDG_STATE_HOME is invalid per the spec and is ignored.
function defaultStateRoot({
  home = require('node:os').userInfo().homedir,
  env = process.env,
} = {}) {
  const xdg = env.XDG_STATE_HOME
  return join(
    typeof xdg === 'string' && isAbsolute(xdg)
      ? xdg
      : join(home, '.local', 'state'),
    'potty',
  )
}

// sun_path limits, excluding the terminating NUL. Obsidian connects by this path.
const MAX_SOCKET_PATH = process.platform === 'darwin' ? 103 : 107

function ensurePrivateDirectory(path) {
  try {
    mkdirSync(path, { mode: 0o700 })
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
  }
  const stat = lstatSync(path)
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid() ||
    (stat.mode & 0o777) !== 0o700
  )
    throw new Error('Unsafe state directory: ' + path)
}

function createProductBinding(owner, { stateRoot = defaultStateRoot() } = {}) {
  const vault = realpathSync(owner.app.vault.adapter.getBasePath())
  const dir = owner.manifest.dir
  if (typeof dir !== 'string' || isAbsolute(dir))
    throw new Error('Invalid plugin directory')
  const plugin = join(vault, dir)
  if (
    plugin === vault ||
    !plugin.startsWith(vault + sep) ||
    realpathSync(plugin) !== plugin
  )
    throw new Error('Unsafe plugin directory')
  if (typeof stateRoot !== 'string' || !isAbsolute(stateRoot))
    throw new Error('Invalid state root')
  // Resolve the existing ancestor before recursive mkdir can write into a
  // synced vault through XDG_STATE_HOME or a symlinked parent.
  function outsideVault(path) {
    if (path === vault || path.startsWith(vault + sep))
      throw new Error('State must be outside the vault')
  }
  outsideVault(stateRoot)
  let ancestor = dirname(stateRoot)
  while (!lstatSync(ancestor, { throwIfNoEntry: false }))
    ancestor = dirname(ancestor)
  outsideVault(realpathSync(ancestor))
  // The parent (for example ~/.local/state) is shared; only Potty's own folders must be private.
  mkdirSync(dirname(stateRoot), { recursive: true, mode: 0o700 })
  const root = join(realpathSync(dirname(stateRoot)), basename(stateRoot))
  outsideVault(root)
  const id = createHash('sha256')
    .update(vault + '\0' + plugin)
    .digest('hex')
    .slice(0, 16)
  const directory = join(root, 'vaults', id)
  if (Buffer.byteLength(join(directory, 'ipc/sidecar.sock')) > MAX_SOCKET_PATH)
    throw new Error('State root is too long for a Unix socket path: ' + root)
  for (const path of [
    root,
    join(root, 'vaults'),
    directory,
    ...['home', 'tmp', 'config', 'cache', 'state', 'data'].map((name) =>
      join(directory, name),
    ),
  ])
    ensurePrivateDirectory(path)
  return { vault, plugin, directory, runId: randomUUID() }
}

// One plugin-owned manager, independent of pane lifetime. Not an app-persistent service.
function createSessionManager(
  binding,
  actualVault,
  { guarded = true, environment } = {},
) {
  const contextPath = join(binding.plugin, 'bundle/sidecar/context.cjs')
  const { validateContext, validateEnvironment } = require(contextPath)
  const validate = () => {
    if (guarded)
      require(binding.plugin + '/diagnostic.cjs').validateVault(
        binding,
        actualVault,
      )
    else if (actualVault !== binding.vault) throw new Error('Wrong vault')
    validateContext(actualVault, binding.runId, {
      guarded,
      directory: binding.directory,
    })
  }
  validate()
  const executable = join(binding.plugin, 'bundle/runtime/node')
  const script = join(binding.plugin, 'bundle/sidecar/manager.mjs')
  const protocol = join(binding.plugin, 'bundle/protocol/wire.cjs')
  for (const path of [
    binding.plugin,
    executable,
    script,
    protocol,
    contextPath,
  ])
    if (realpathSync(path) !== path) throw new Error('Unsafe terminal path')
  const {
    VERSION,
    MAX_STARTUP_BYTES,
    validateProfile,
    MAX_FRAME_BYTES,
    MAX_REQUEST_BYTES,
    bytes,
    validateRequest,
    validateSnapshot,
    lineReader,
  } = require(protocol)
  if (!guarded) {
    environment ||= {
      ...process.env,
      HOME: require('node:os').userInfo().homedir,
    }
    validateEnvironment(environment)
  }
  const configuration =
    JSON.stringify({
      guarded,
      directory: binding.directory,
      ...(!guarded ? { environment } : {}),
    }) + '\n'
  if (bytes(configuration) > MAX_STARTUP_BYTES)
    throw new Error('Launch configuration limit exceeded')
  const socketPath = join(binding.directory, 'ipc/sidecar.sock')
  const child = spawn(
    executable,
    [script, actualVault, binding.runId, '--configured'],
    {
      cwd: binding.directory,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: join(binding.directory, 'home'),
        TMPDIR: join(binding.directory, 'tmp'),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  )
  child.stdin.write(configuration)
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
  async function open(
    onMessage,
    sessionId,
    profile = { mode: guarded ? 'clean' : 'user' },
    options = {},
    command,
  ) {
    validate()
    if (!sessionId && !command) {
      validateProfile(profile)
      if (guarded && profile.mode !== 'clean')
        throw new Error('User shell is disabled in the guarded diagnostic')
    }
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
    let sequence = 0,
      attached = false,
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
          command ||
            (sessionId
              ? { type: 'attach', sessionId }
              : {
                  type: 'spawn',
                  cols: 80,
                  rows: 24,
                  profile,
                  folder: options.folder,
                  scrollback: options.scrollback,
                }),
        )
      } else if (command?.type === 'list' && m?.type === 'sessions') {
        if (!Array.isArray(m.sessions) || m.sessions.length > 4)
          throw new Error('Invalid session list')
        for (const s of m.sessions) {
          validateRequest({ type: 'attach', sessionId: s.id })
          validateRequest({ type: 'rename', name: s.name })
          if (
            typeof s.attached !== 'boolean' ||
            (s.pid !== null && !Number.isInteger(s.pid))
          )
            throw new Error('Invalid session')
        }
        resolveOpen(m.sessions)
        socket.destroy()
        return false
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
        onMessage({
          type: 'ready',
          version: VERSION,
          sessionId: id,
          pid,
          shell: m.shell,
          name: m.name,
        })
        resolveOpen(connection)
      } else if (
        attached &&
        ['snapshot', 'notice', 'exit', 'detached'].includes(m?.type) &&
        m.sessionId === id
      ) {
        if (m.type === 'snapshot') {
          if (!Number.isSafeInteger(m.sequence) || m.sequence <= sequence)
            throw new Error('Invalid snapshot sequence')
          sequence = m.sequence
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
  const list = () => open(() => {}, undefined, undefined, {}, { type: 'list' })
  return { open, list, close, pid: child.pid, closed }
}
module.exports = {
  createSessionManager,
  createProductBinding,
  defaultStateRoot,
}
