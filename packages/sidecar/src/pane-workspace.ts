import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs'
import { basename, join, relative } from 'node:path'
import wire from '../../protocol/src/wire.ts'
import type { Snapshot, TerminalInput } from '@potty/protocol'
import host from './host.ts'
import type { Connection, Manager } from './types.ts'
import {
  PaneRefusal,
  servePane,
  type PaneRequest,
  type Direction,
} from './pane-socket.ts'

export type PaneLayout = {
  panes: { id: string; name: string; snapshot?: Snapshot }[]
  focused: string
  direction: Direction
  size: number
  notice?: string
}
export type PaneWorkspace = {
  focus(id: string): boolean
  send(id: string, event: TerminalInput): boolean
  close(): Promise<void>
  closed: Promise<void>
}

type Options = {
  root: string
  browser: string
  agent?: string[]
  allowInput?: boolean
  executable?: string
  signal?: AbortSignal
  validateDirectory?(path: string): void
}

type Slot = PaneLayout['panes'][number] & {
  command: string
  readonly tty: string | null
  channel: Connection
}
const reverse = {
  right: 'left',
  left: 'right',
  up: 'down',
  down: 'up',
} as const

// Only inspect the terminal of the process we just launched. The caller's
// claimed PID and TTY never select a process or grant access to one.
function terminal(pid: number) {
  try {
    const path =
      process.platform === 'linux'
        ? readlinkSync('/proc/' + pid + '/fd/0')
        : '/dev/' +
          execFileSync('/bin/ps', ['-p', String(pid), '-o', 'tty='], {
            env: { PATH: '/usr/bin:/bin' },
            encoding: 'utf8',
            timeout: 500,
            maxBuffer: 256,
            stdio: ['ignore', 'pipe', 'ignore'],
          }).trim()
    if (/^\/dev\/(?:pts\/\d+|tty[\w-]+)$/.test(path)) return path
  } catch {
    /* The program may have closed its input. */
  }
  return null
}

function approvedBrowser(path: string) {
  if (
    typeof path !== 'string' ||
    !path.startsWith('/') ||
    basename(path) !== 'terminal-browser' ||
    /[\x00-\x1f\x7f]/.test(path)
  )
    throw Error(
      'Provide the absolute path to the trusted terminal-browser executable',
    )
  const browser = realpathSync(path)
  // The trusted env launcher treats any word containing '=' as an assignment.
  if (browser.includes('=')) throw Error('Choose a browser path without "="')
  accessSync(browser, constants.X_OK)
  const info = lstatSync(browser)
  if (
    !info.isFile() ||
    (info.mode & 0o022) !== 0 ||
    (info.uid !== 0 && info.uid !== process.getuid?.())
  )
    throw Error(
      'Expected an executable owned by you or root without shared write access',
    )
  return {
    browser,
    check(executable: string) {
      const current = lstatSync(browser)
      if (
        (executable !== path && executable !== browser) ||
        current.ino !== info.ino ||
        current.dev !== info.dev ||
        current.size !== info.size ||
        current.ctimeMs !== info.ctimeMs
      )
        throw new PaneRefusal('Browser executable is not approved')
    },
  }
}

export async function openPanes(
  options: Options,
  render: (layout: PaneLayout) => void,
): Promise<PaneWorkspace> {
  const { agent, allowInput = false } = options
  options.signal?.throwIfAborted()
  if (typeof allowInput !== 'boolean' || (allowInput && !agent))
    throw Error('Pane input requires an explicit agent command')
  if (agent) {
    wire.validateArgv(agent)
    if (agent[0].includes('=')) throw Error('Choose an agent path without "="')
    try {
      accessSync(agent[0], constants.X_OK)
      if (!lstatSync(realpathSync(agent[0])).isFile()) throw Error()
    } catch {
      throw Error('Choose an executable agent program')
    }
  }
  const root = realpathSync(options.root)
  options.validateDirectory?.(root)
  const approved = approvedBrowser(options.browser)
  const directory = realpathSync(mkdtempSync('/tmp/pt-panes-'))
  const identity = lstatSync(directory)
  const bin = join(directory, 'bin')
  const tab = randomUUID()
  const main = randomUUID()
  const slots = new Map<string, Slot>()
  const endpoints = new Set<Awaited<ReturnType<typeof servePane>>>()
  let focused: string = main
  let direction: Direction = 'right',
    size = 0.5
  let manager: Manager | undefined,
    launching = false,
    stopping = false
  const ended = Promise.withResolvers<void>()

  function show(notice?: string) {
    if (stopping || !slots.size) return
    render({
      focused,
      direction,
      size,
      notice,
      panes: [...slots.values()].map(({ id, name, snapshot }) => ({
        id,
        name,
        snapshot,
      })),
    })
  }
  function focus(id: string) {
    if (stopping || !slots.has(id)) return false
    if (focused !== id) {
      focused = id
      show()
    }
    return true
  }
  function send(id: string, event: TerminalInput) {
    return !stopping && slots.get(id)?.channel.send(event) === true
  }
  async function close() {
    if (stopping) return ended.promise
    stopping = true
    options.signal?.removeEventListener('abort', abort)
    slots.clear()
    try {
      await Promise.all([...endpoints].map((socket) => socket.close()))
      await manager?.close()
      const current = lstatSync(directory)
      if (
        current.ino === identity.ino &&
        current.dev === identity.dev &&
        current.isDirectory()
      )
        rmSync(directory, { recursive: true, force: true })
      ended.resolve()
    } catch (error) {
      ended.reject(error)
    }
    return ended.promise
  }
  const abort = () => {
    void close().catch(() => {})
  }
  function pane(id: string) {
    return { id, tab }
  }

  async function respond(
    source: string,
    msg: PaneRequest,
    signal: AbortSignal,
  ) {
    if (stopping || signal.aborted || !slots.has(source))
      throw new PaneRefusal('Pane closed')
    switch (msg.method) {
      case 'hello':
        return {
          name: 'potty',
          methods: [
            'getCurrentPane',
            'listPanes',
            'neighbor',
            'focusPane',
            ...(source === main ? ['split'] : []),
            ...(allowInput ? ['sendText', 'pasteKey'] : []),
          ],
        }
      case 'getCurrentPane': {
        const { tty } = msg.params
        const target = [...slots.values()].find(
          (slot) => tty !== null && slot.tty === tty,
        )
        return { pane: pane(target?.id ?? source) }
      }
      case 'listPanes':
        return {
          panes: [...slots.values()].map(({ id, tty, command }) => ({
            ...pane(id),
            tty,
            command,
          })),
        }
      case 'focusPane':
        if (!focus(msg.params.pane)) throw new PaneRefusal('Unknown pane')
        return {}
      case 'sendText':
      case 'pasteKey': {
        if (!allowInput || msg.params.pane !== main)
          throw new PaneRefusal('Agent input was not granted to this pane')
        if (msg.method === 'sendText' && !msg.params.text) return {}
        const input: TerminalInput =
          msg.method === 'pasteKey'
            ? { type: 'input', text: '\x16' }
            : { type: 'paste', text: msg.params.text }
        if (!send(main, input)) throw new PaneRefusal('Agent input unavailable')
        return {}
      }
      case 'neighbor': {
        const { from, direction: to } = msg.params
        if (from.tab !== tab || !slots.has(from.id))
          throw new PaneRefusal('Unknown pane')
        const other = [...slots.keys()].find((id) => id !== from.id)
        return {
          pane:
            other && to === (from.id === main ? direction : reverse[direction])
              ? pane(other)
              : null,
        }
      }
      case 'split': {
        const { from, direction: to, size: fraction, command, tty } = msg.params
        if (
          source !== main ||
          from.id !== main ||
          from.tab !== tab ||
          slots.size !== 1 ||
          launching
        )
          throw new PaneRefusal('Split unavailable')
        const { cwd } = msg.caller
        const folder = relative(root, cwd)
        if (
          folder === '..' ||
          folder.startsWith('../') ||
          realpathSync(cwd) !== cwd ||
          !lstatSync(cwd).isDirectory()
        )
          throw new PaneRefusal('Split directory outside project')
        options.validateDirectory?.(cwd)
        const parent = slots.get(main)!.tty
        const [executable, ...args] = command
        approved.check(executable)
        const valid = [
          'open',
          '--split-dir=' + to,
          ...(tty ? ['--parent-tty=' + tty] : []),
        ]
        if (
          (tty !== null && tty !== parent) ||
          args.length !== valid.length ||
          args.some((arg, i) => arg !== valid[i])
        )
          throw new PaneRefusal(
            'Only an approved local browser split is available',
          )
        launching = true
        try {
          direction = to
          size = fraction ?? 0.5
          await launch(
            randomUUID(),
            [approved.browser, ...valid],
            folder || undefined,
            signal,
          )
        } finally {
          launching = false
        }
        return {}
      }
    }
  }

  async function launch(
    id: string,
    command: string[],
    folder?: string,
    signal?: AbortSignal,
  ) {
    const ready = Promise.withResolvers<void>()
    const endpoint = await servePane(directory, async (msg, request) => {
      await ready.promise
      return respond(id, msg, request)
    })
    endpoints.add(endpoint)
    const release = () => {
      endpoints.delete(endpoint)
      void endpoint.close()
      if (!slots.delete(id) || stopping) return
      if (id === main) {
        void close()
        return
      }
      focused = main
      show()
    }
    try {
      if (stopping || signal?.aborted) throw new PaneRefusal('Pane closed')
      const name = id === main ? (agent ? 'Agent' : 'Shell') : 'Browser'
      let snapshot: Snapshot | undefined
      const channel = await manager!.open(
        (event) => {
          if (event.type === 'snapshot') {
            snapshot = event.snapshot
            const slot = slots.get(id)
            if (slot) {
              slot.snapshot = snapshot
              show()
            }
          } else if (event.type === 'notice') show(event.message)
        },
        undefined,
        { mode: 'clean' },
        {
          name,
          folder,
          // env replaces itself with the executable. No shell interprets argv.
          argv: [
            '/usr/bin/env',
            'TERMINAL_BROWSER_TERMINAL_SOCKET=' + endpoint.path,
            'PATH=' + bin + ':/usr/bin:/bin',
            ...command,
          ],
        },
      )
      if (stopping || signal?.aborted) {
        channel.send({ type: 'kill' })
        await channel.detach()
        throw new PaneRefusal('Pane closed')
      }
      let tty = terminal(channel.pid)
      slots.set(id, {
        id,
        name,
        snapshot,
        channel,
        command: basename(command[0]!),
        get tty() {
          // A Linux child can still have the worker's pipe on fd 0 at ready.
          // Retry a miss on demand, then keep the first verified terminal.
          if (tty === null && process.platform === 'linux')
            tty = terminal(channel.pid)
          return tty
        },
      })
      void channel.closed.then(release)
      focused = id
      show()
    } catch (error) {
      release()
      throw error
    } finally {
      ready.resolve()
    }
  }

  try {
    mkdirSync(bin, { mode: 0o700 })
    symlinkSync(approved.browser, join(bin, 'terminal-browser'))
    const binding = host.projectBinding(root, { stateRoot: directory })
    manager = host.connectProject(binding, {
      executable: options.executable,
      tasks: true,
      cleanOnly: true,
      sessionLimit: 2,
    })
    if (!manager.owned || manager.persistent)
      throw Error('Dedicated pane manager required')
    options.signal?.addEventListener('abort', abort, { once: true })
    void manager.closed.then(close).catch(() => {})
    await launch(
      main,
      agent ?? ['/bin/bash', '--noprofile', '--norc', '+H', '-i'],
    )
    return { focus, send, close, closed: ended.promise }
  } catch (error) {
    await close()
    throw error
  }
}
