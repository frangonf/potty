const { spawn } = require('node:child_process')
const { createConnection } = require('node:net')
const { readFileSync, lstatSync, realpathSync, mkdirSync } = require('node:fs')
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

// Never remove, replace or signal a discovered endpoint. Only an authenticated
// protocol command may stop a manager started by a different host.
function discover(directory, version) {
  const ipc = join(directory, 'ipc')
  const socket = join(ipc, 'sidecar.sock')
  const path = join(ipc, 'manager.json')
  const stat = (file) => lstatSync(file, { throwIfNoEntry: false })
  function check(file, kind, mode) {
    const info = stat(file)
    if (!info) return false
    if (
      !info[kind]() ||
      info.uid !== process.getuid() ||
      (info.mode & 0o777) !== mode
    )
      throw new Error('Unsafe sidecar endpoint')
    return info
  }
  if (!check(ipc, 'isDirectory', 0o700)) return
  const meta = check(path, 'isFile', 0o600)
  if (!meta) {
    if (stat(socket))
      throw new Error(
        'Unknown sidecar endpoint. Check for an older or stale manager.',
      )
    return
  }
  if (meta.size > 1024) throw new Error('Invalid sidecar descriptor')
  const info = JSON.parse(readFileSync(path, 'utf8'))
  if (info?.version !== version)
    throw new Error('Incompatible sidecar. Stop it with the matching plugin.')
  if (!check(socket, 'isSocket', 0o600))
    throw new Error(
      'Stale sidecar descriptor. Check the manager before recovery.',
    )
  if (
    !Number.isSafeInteger(info.pid) ||
    info.pid < 1 ||
    typeof info.runId !== 'string' ||
    !info.runId ||
    typeof info.persistent !== 'boolean'
  )
    throw new Error('Invalid sidecar descriptor')
  return info
}
function createSessionManager(
  binding,
  actualVault,
  {
    guarded = true,
    environment,
    persistent = false,
    existingOnly = false,
  } = {},
) {
  if (guarded && persistent)
    throw new Error('Persistence disabled for guarded sessions')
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
      ...(!guarded ? { environment, persistent } : {}),
    }) + '\n'
  if (bytes(configuration) > MAX_STARTUP_BYTES)
    throw new Error('Launch configuration limit exceeded')
  const socketPath = join(binding.directory, 'ipc/sidecar.sock')
  const existing = guarded ? null : discover(binding.directory, VERSION)
  if (existingOnly && !existing) return null
  const identity = existing?.runId ?? binding.runId
  const lifetime = existing?.persistent ?? persistent
  const child = existing
    ? null
    : spawn(executable, [script, actualVault, binding.runId, '--configured'], {
        cwd: binding.directory,
        env: {
          PATH: '/usr/bin:/bin',
          HOME: join(binding.directory, 'home'),
          TMPDIR: join(binding.directory, 'tmp'),
        },
        detached: lifetime,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
  child?.stdin.write(configuration)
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
  const startup = existing
    ? undefined
    : setTimeout(() => {
        rejectReady(new Error('Sidecar startup timed out'))
        void close()
      }, 5000)
  const closed = existing
    ? Promise.resolve()
    : new Promise((resolve) =>
        child.once('close', () => {
          ended = true
          clearTimeout(startup)
          clearTimeout(termTimer)
          clearTimeout(killTimer)
          rejectReady(new Error(stderr.trim() || 'Sidecar closed'))
          resolve()
        }),
      )
  if (existing) resolveReady()
  else {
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
  }
  function close() {
    if (stopping || ended) return closed
    stopping = true
    clearTimeout(startup)
    rejectReady(new Error('Sidecar stopped'))
    if (!child) return closed
    child.stdin.end()
    if (lifetime) {
      child.unref()
      child.stdout.unref?.()
      child.stderr.unref?.()
      return Promise.resolve()
    }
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
      command?.type === 'shutdown' ? 10000 : 5000,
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
      } else if (command?.type === 'shutdown' && m?.type === 'stopped') {
        resolveOpen()
        socket.destroy()
        return false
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
        if (m.type === 'exit') {
          finishing = true
          socket.end()
        }
      } else throw new Error('Invalid sidecar message')
    })
    socket.on('connect', () =>
      send({
        type: 'hello',
        version: VERSION,
        vault: actualVault,
        runId: identity,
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
  async function stop() {
    if (guarded) return close()
    await open(() => {}, undefined, undefined, {}, { type: 'shutdown' })
    stopping = true
    if (child) await closed
    const deadline = Date.now() + 3000
    while (lstatSync(socketPath, { throwIfNoEntry: false })) {
      if (Date.now() > deadline)
        throw new Error('Sidecar endpoint still present')
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }
  return {
    open,
    list,
    close,
    stop,
    persistent: lifetime,
    pid: child?.pid ?? existing.pid,
    closed,
    get ended() {
      return (
        ended ||
        stopping ||
        (!!existing && !lstatSync(socketPath, { throwIfNoEntry: false }))
      )
    },
  }
}
module.exports = {
  createSessionManager,
  createProductBinding,
  defaultStateRoot,
}
