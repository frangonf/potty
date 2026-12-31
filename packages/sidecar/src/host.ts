import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { readFileSync, lstatSync, realpathSync, mkdirSync } from 'node:fs'
import { randomUUID, createHash } from 'node:crypto'
import { join, relative, isAbsolute, sep, dirname, basename } from 'node:path'
import type { Request, ShellProfile } from '@potty/protocol'

import type {
  Binding,
  Command,
  Connection,
  ConnectOptions,
  Listener,
  Manager,
  OpenOptions,
} from './types.ts'

// Per-user state, following XDG on every platform. Never inside the vault, where sync services would see it.
// A relative XDG_STATE_HOME is invalid per the spec and is ignored.

function defaultStateRoot({
  home = require('node:os').userInfo().homedir,
  env = process.env,
}: { home?: string; env?: NodeJS.ProcessEnv } = {}) {
  const xdg = env.XDG_STATE_HOME
  return join(
    typeof xdg === 'string' && isAbsolute(xdg)
      ? xdg
      : join(home, '.local', 'state'),
    'potty',
  )
}

// sun_path limits, excluding the terminating NUL. Clients connect by this path.
const MAX_SOCKET_PATH = process.platform === 'darwin' ? 103 : 107

function ensurePrivateDirectory(path: string) {
  try {
    mkdirSync(path, { mode: 0o700 })
  } catch (e) {
    if (e.code !== 'EEXIST') throw e
  }
  const stat = lstatSync(path)
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o777) !== 0o700
  )
    throw new Error('Unsafe state directory: ' + path)
}

function projectBinding(
  path: string,
  {
    stateRoot = defaultStateRoot(),
    scope,
  }: { stateRoot?: string; scope?: string } = {},
) {
  const project = realpathSync(path)
  if (!lstatSync(project).isDirectory())
    throw new Error('Expected a project directory')
  const namespace = scope ? 'vaults' : 'projects'
  if (typeof stateRoot !== 'string' || !isAbsolute(stateRoot))
    throw new Error('Invalid state root')
  // Resolve the existing ancestor before recursive mkdir can write into a
  // synced vault through XDG_STATE_HOME or a symlinked parent.

  function checkLocation(path: string) {
    if (scope && (path === project || path.startsWith(project + sep)))
      throw new Error('State must be outside the vault')
  }
  checkLocation(stateRoot)
  let ancestor = dirname(stateRoot)
  while (!lstatSync(ancestor, { throwIfNoEntry: false }))
    ancestor = dirname(ancestor)
  checkLocation(realpathSync(ancestor))
  // The parent (for example ~/.local/state) is shared; only Potty's own folders must be private.
  mkdirSync(dirname(stateRoot), { recursive: true, mode: 0o700 })
  const root = join(realpathSync(dirname(stateRoot)), basename(stateRoot))
  checkLocation(root)
  const id = createHash('sha256')
    .update(project + '\0' + (scope || ''))
    .digest('hex')
    .slice(0, 16)
  const directory = join(root, namespace, id)
  if (Buffer.byteLength(join(directory, 'ipc/sidecar.sock')) > MAX_SOCKET_PATH)
    throw new Error('State root is too long for a Unix socket path: ' + root)
  for (const path of [
    root,
    join(root, namespace),
    directory,
    ...['home', 'tmp', 'config', 'cache', 'state', 'data'].map((name) =>
      join(directory, name),
    ),
  ])
    ensurePrivateDirectory(path)
  return { root: project, directory, runId: randomUUID(), standalone: !scope }
}
// Never remove, replace or signal a discovered endpoint. Only an authenticated
// protocol command may stop a manager started by a different host.

function discover(
  directory: string,
  version: number,
):
  | {
      version: number
      runId: string
      pid: number
      persistent: boolean
      cleanOnly?: boolean
    }
  | undefined {
  const ipc = join(directory, 'ipc')
  const socket = join(ipc, 'sidecar.sock')
  const path = join(ipc, 'manager.json')

  const stat = (file: string) => lstatSync(file, { throwIfNoEntry: false })

  function check(
    file: string,
    kind: 'isDirectory' | 'isFile' | 'isSocket',
    mode: number,
  ) {
    const info = stat(file)
    if (!info) return false
    if (
      !info[kind]() ||
      info.uid !== process.getuid?.() ||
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
  const contents = readFileSync(path, 'utf8')
  let info
  try {
    info = JSON.parse(contents)
  } catch {
    throw new Error('Invalid sidecar descriptor')
  }
  if (info?.version !== version)
    throw new Error('Incompatible sidecar. Stop it with the matching host.')
  if (
    !Number.isSafeInteger(info.pid) ||
    info.pid < 1 ||
    typeof info.runId !== 'string' ||
    !info.runId ||
    (info.cleanOnly !== undefined && typeof info.cleanOnly !== 'boolean') ||
    typeof info.persistent !== 'boolean'
  )
    throw new Error('Invalid sidecar descriptor')
  if (!check(socket, 'isSocket', 0o600))
    throw new Error(
      'Stale sidecar descriptor. Check the manager before recovery.',
    )
  return info
}
function connectProject(
  binding: Binding,
  options?: ConnectOptions & { existingOnly?: false },
): Manager

function connectProject(
  binding: Binding,
  options?: ConnectOptions,
): Manager | null

function connectProject(
  binding: Binding,
  {
    guarded = false,
    cleanOnly = false,
    tasks = false,
    journal = false,
    sessionLimit,
    environment,
    persistent = false,
    existingOnly = false,
    runId: expectedRunId,
    executable = process.execPath,
    validateHost = () => {},
  }: ConnectOptions = {},
): Manager | null {
  if (guarded && persistent)
    throw new Error('Persistence disabled for guarded sessions')
  if (expectedRunId !== undefined) {
    if (guarded)
      throw new Error(
        'Manager identity pinning is unavailable for guarded sessions',
      )
    if (!existingOnly)
      throw new Error('Manager identity pinning requires an existing manager')
    if (
      typeof expectedRunId !== 'string' ||
      !expectedRunId ||
      expectedRunId.length > 128 ||
      /[\x00-\x1f\x7f]/.test(expectedRunId)
    )
      throw new Error('Invalid manager launch identity')
  }
  const context: typeof import('./context.ts').default = require('./context.cjs')
  const project = binding.root
  const validate = () => {
    validateHost()
    context.validateContext(project, binding.runId, {
      guarded,
      directory: binding.directory,
    })
  }
  validate()
  const script = join(__dirname, 'manager.mjs')
  const protocol = join(__dirname, '../protocol/wire.cjs')
  for (const path of [
    executable,
    script,
    protocol,
    join(__dirname, 'context.cjs'),
  ]) {
    if (realpathSync(path) !== path) throw new Error('Unsafe terminal path')
  }

  const wire: typeof import('../../protocol/src/wire.ts').default = require(
    protocol,
  )
  const {
    VERSION,
    MAX_STARTUP_BYTES,
    DEFAULT_SESSION_LIMIT,
    MAX_SESSION_LIMIT,
    MAX_FRAME_BYTES,
    MAX_REQUEST_BYTES,
    bytes,
    lineReader,
  } = wire
  if (!guarded) {
    if (cleanOnly) environment = { HOME: join(binding.directory, 'home') }
    environment ||= {
      ...process.env,
      HOME: require('node:os').userInfo().homedir,
    }
    context.validateEnvironment(environment)
  }
  if (sessionLimit !== undefined) {
    wire.validateSessionLimit(sessionLimit)
    if (guarded || !binding.standalone) throw Error('Session limit unavailable')
  }
  const configuration =
    JSON.stringify({
      guarded,
      directory: binding.directory,
      ...(!guarded
        ? {
            environment,
            persistent,
            cleanOnly,
            tasks,
            journal,
            standalone: binding.standalone,
            sessionLimit,
          }
        : {}),
    }) + '\n'
  if (bytes(configuration) > MAX_STARTUP_BYTES)
    throw new Error('Launch configuration limit exceeded')
  const socketPath = join(binding.directory, 'ipc/sidecar.sock')
  const existing = guarded ? null : discover(binding.directory, VERSION)
  if (existingOnly && !existing) return null
  if (expectedRunId !== undefined && existing?.runId !== expectedRunId)
    throw new Error('Sidecar changed. Reconnect and list sessions again.')
  if (existing && sessionLimit !== undefined)
    throw Error(
      'Manager already running. Use potty limit to change the session limit.',
    )
  // The host can reuse a binding across manager launches. Only the guarded
  // fixture requires a fixed identity. A prior client must not control a replacement.
  const identity = existing?.runId ?? (guarded ? binding.runId : randomUUID())
  function managerChanged() {
    if (!existing) return false
    const current = discover(binding.directory, VERSION)
    return current?.runId !== identity || current.pid !== existing.pid
  }
  if (existing && cleanOnly && !existing.cleanOnly)
    throw new Error('An existing manager is not clean-only')
  const lifetime = existing?.persistent ?? persistent
  const child = existing
    ? null
    : spawn(executable, [script, project, identity, '--configured'], {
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
    stderr = ''

  let termTimer: NodeJS.Timeout | undefined

  let killTimer: NodeJS.Timeout | undefined

  let resolveReady: () => void = () => {}

  let rejectReady: (error: Error) => void = () => {}

  const ready: Promise<void> = new Promise((resolve, reject) => {
    resolveReady = resolve
    rejectReady = reject
  })
  // The host may shut down before the first connection.
  void ready.catch(() => {})
  const startup = existing
    ? undefined
    : setTimeout(() => {
        rejectReady(new Error('Sidecar startup timed out'))
        void close()
      }, 5000)

  const closed: Promise<void> = !child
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
  if (!child) resolveReady()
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
        !wire.isRecord(m) ||
        m.type !== 'listening' ||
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
      // Piped output is a socket, which can outlive the host without holding it.
      for (const output of [child.stdout, child.stderr])
        (output as import('node:net').Socket).unref?.()
      return Promise.resolve()
    }
    termTimer = setTimeout(() => child.kill('SIGTERM'), 4500)
    killTimer = setTimeout(() => child.kill('SIGKILL'), 6500)
    return closed
  }

  async function open(
    onMessage: Listener,
    sessionId?: string,
    profile: ShellProfile = { mode: guarded || cleanOnly ? 'clean' : 'user' },
    options: OpenOptions & { overview?: boolean } = {},
    command?: Command,
  ): Promise<any> {
    validate()
    if (sessionId !== undefined || options.observe) {
      wire.validateRequest({ type: 'attach', sessionId })
    } else if (!command) {
      wire.validateProfile(profile)
      if (cleanOnly && profile.mode !== 'clean')
        throw new Error('Only clean shells allowed')
      if (guarded && profile.mode !== 'clean')
        throw new Error('User shell is disabled in the guarded diagnostic')
    }
    await ready
    if (stopping || ended) throw new Error('Sidecar stopped')
    if (managerChanged())
      throw new Error('Sidecar changed. Reconnect and list sessions again.')

    const endpoints: [string, number, 'isDirectory' | 'isSocket'][] = [
      [join(binding.directory, 'ipc'), 0o700, 'isDirectory'],
      [socketPath, 0o600, 'isSocket'],
    ]
    for (const [path, mode, kind] of endpoints) {
      const stat = lstatSync(path)
      if (
        !stat[kind]() ||
        stat.uid !== process.getuid?.() ||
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
      id = '',
      pid = 0,
      finishing = false

    let resolveOpen: (value?: unknown) => void = () => {}

    let rejectOpen: (error: Error) => void = () => {}
    const opened = new Promise((resolve, reject) => {
      resolveOpen = resolve
      rejectOpen = reject
    })
    const timeout = setTimeout(
      () => fail(new Error('Session handshake timed out')),
      command?.type === 'shutdown' ? 10000 : 5000,
    )

    const connectionClosed: Promise<void> = new Promise((resolve) =>
      socket.once('close', () => {
        clearTimeout(timeout)
        rejectOpen(new Error('Session connection closed'))
        onMessage({ type: 'closed' })
        resolve()
      }),
    )

    function fail(error: NodeJS.ErrnoException) {
      if (finishing) return
      finishing = true
      rejectOpen(error)
      onMessage({ type: 'error', message: error.message, code: error.code })
      socket.destroy()
    }

    function send(message: Request) {
      if (finishing || socket.destroyed) return false
      try {
        wire.validateRequest(message)
        const frame = JSON.stringify(message) + '\n'
        if (socket.writableLength + bytes(frame) > MAX_REQUEST_BYTES)
          throw new Error('Input queue limit exceeded')
        return socket.write(frame)
      } catch (e) {
        fail(e)
        return false
      }
    }

    const connection: Connection = {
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
    const pictures = wire.imageReader()
    const messages = lineReader(MAX_FRAME_BYTES, (m) => {
      if (!wire.isRecord(m) || typeof m.type !== 'string')
        throw Error('Invalid sidecar message')
      if (m.type === 'error') {
        if (
          typeof m.message !== 'string' ||
          (m.code !== undefined && typeof m.code !== 'string')
        )
          throw Error('Invalid sidecar error')
        const error: NodeJS.ErrnoException = new Error(m.message)
        error.code = m.code
        fail(error)
        return false
      }
      if (!attached && m.type === 'ready' && m.version === VERSION) {
        send(
          command ||
            (sessionId !== undefined
              ? { type: options.observe ? 'observe' : 'attach', sessionId }
              : {
                  type: 'spawn',
                  cols: 80,
                  rows: 24,
                  profile,
                  folder: options.folder,
                  name: options.name,
                  argv: options.argv,
                  capture: options.capture,
                  receiptId: options.receiptId,
                  scrollback: options.scrollback,
                }),
        )
      } else if (command?.type === 'shutdown' && m.type === 'stopped') {
        resolveOpen()
        socket.destroy()
        return false
      } else if (command?.type === 'transcript' && m.type === 'transcript') {
        if (m.sessionId !== command.sessionId)
          throw Error('Unexpected transcript')
        wire.validateTranscript(m.transcript)
        resolveOpen(m.transcript)
        socket.destroy()
        return false
      } else if (
        command?.type === 'setSessionLimit' &&
        m.type === 'sessionLimit'
      ) {
        if (m.limit !== command.limit) throw Error('Unexpected session limit')
        resolveOpen(m.limit)
        socket.destroy()
        return false
      } else if (command?.type === 'list' && m.type === 'sessions') {
        const { sessionLimit = DEFAULT_SESSION_LIMIT } = m
        wire.validateSessionLimit(sessionLimit)
        // A live reduction can leave more sessions than the new launch limit.
        if (!Array.isArray(m.sessions) || m.sessions.length > MAX_SESSION_LIMIT)
          throw new Error('Invalid session list')
        for (const s of m.sessions) {
          wire.validateRequest({ type: 'attach', sessionId: s.id })
          wire.validateRequest({ type: 'rename', name: s.name })
          if (
            typeof s.attached !== 'boolean' ||
            (s.pid !== null && !Number.isInteger(s.pid))
          )
            throw new Error('Invalid session')
        }
        m.history ??= []
        if (!Array.isArray(m.history) || m.history.length > 32)
          throw new Error('Invalid job history')
        for (const job of m.history) {
          wire.validateRequest({ type: 'attach', sessionId: job.id })
          wire.validateRequest({ type: 'rename', name: job.name })
          if (
            !Number.isInteger(job.exitCode) ||
            !Number.isSafeInteger(job.ended)
          )
            throw new Error('Invalid job result')
        }
        resolveOpen(
          options.overview
            ? { sessions: m.sessions, history: m.history, sessionLimit }
            : m.sessions,
        )
        socket.destroy()
        return false
      } else if (
        !attached &&
        m.type === 'attached' &&
        !command &&
        (sessionId === undefined || m.sessionId === sessionId) &&
        typeof m.sessionId === 'string' &&
        wire.integer(m.pid) &&
        typeof m.name === 'string' &&
        context.isShell(m.shell)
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
          readOnly: m.readOnly === true,
        })
        resolveOpen(connection)
      } else if (attached && m.sessionId === id) {
        const sessionId = id
        if (m.type === 'pixels') pictures.add(m.tile)
        else if (m.type === 'snapshot') {
          if (
            !wire.integer(m.sequence) ||
            !Number.isSafeInteger(m.sequence) ||
            m.sequence <= sequence
          )
            throw Error('Invalid snapshot sequence')
          sequence = m.sequence
          pictures.restore(m.snapshot)
          wire.validateSnapshot(m.snapshot)
          onMessage({
            type: 'snapshot',
            sessionId,
            sequence,
            snapshot: m.snapshot,
          })
        } else if (m.type === 'notice' && typeof m.message === 'string') {
          onMessage({ type: 'notice', sessionId, message: m.message })
        } else if (m.type === 'detached') {
          onMessage({ type: 'detached', sessionId })
        } else if (
          m.type === 'exit' &&
          wire.integer(m.exitCode) &&
          (m.signal === undefined || wire.integer(m.signal)) &&
          (m.message === undefined || typeof m.message === 'string')
        ) {
          onMessage({
            type: 'exit',
            sessionId,
            exitCode: m.exitCode,
            signal: m.signal,
            message: m.message,
          })
          finishing = true
          socket.end()
        } else throw Error('Invalid sidecar message')
      } else throw new Error('Invalid sidecar message')
    })
    socket.on('connect', () =>
      send({
        type: 'hello',
        version: VERSION,
        vault: project,
        runId: identity,
      }),
    )
    socket.on('data', (chunk: Buffer) => {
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
    setSessionLimit: (limit) =>
      open(
        () => {},
        undefined,
        undefined,
        {},
        { type: 'setSessionLimit', limit },
      ),
    transcript: (sessionId) =>
      open(
        () => {},
        undefined,
        undefined,
        {},
        { type: 'transcript', sessionId },
      ),
    overview: () =>
      open(
        () => {},
        undefined,
        undefined,
        { overview: true },
        { type: 'list' },
      ),
    owned: !existing,
    cleanOnly: existing?.cleanOnly ?? cleanOnly,
    persistent: lifetime,
    pid: child?.pid ?? existing?.pid,
    runId: identity,
    closed,
    get ended() {
      if (ended || stopping) return true
      try {
        return managerChanged()
      } catch {
        // Drop the cached handle. Fresh discovery will report the endpoint error.
        return true
      }
    },
  }
}
export default { defaultStateRoot, projectBinding, connectProject }
