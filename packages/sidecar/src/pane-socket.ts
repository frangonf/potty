// Optional terminal-browser protocol v1. This socket never speaks the
// manager protocol and never accepts a project, environment or session grant.
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { chmodSync, lstatSync, realpathSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import wire from '../../protocol/src/wire.ts'

export type Pane = { id: string; tab: string }
export type Direction = 'right' | 'left' | 'up' | 'down'
type Tty = { tty: string | null }
type Target = { pane: string }
type Neighbor = { from: Pane; direction: Direction }
type Parameters = {
  hello: { protocol: 1 }
  getCurrentPane: Tty & { cwd: string }
  listPanes: Tty
  neighbor: Neighbor
  split: Neighbor &
    Tty & { command: [string, ...string[]]; size: number | null }
  focusPane: Target
  sendText: Target & { text: string }
  pasteKey: Target
}
export type PaneRequest = {
  [M in keyof Parameters]: {
    id: string
    method: M
    params: Parameters[M]
    caller: { pid: number; cwd: string }
  }
}[keyof Parameters]

/** Only fixed messages may cross this boundary. Do not send exceptions or requests. */
export class PaneRefusal extends Error {}

function exact(
  value: unknown,
  ...fields: string[]
): value is Record<string, unknown> {
  return (
    wire.isRecord(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((key) => Object.hasOwn(value, key))
  )
}
function id(value: unknown) {
  return typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value)
}
function directory(value: unknown) {
  return (
    typeof value === 'string' &&
    value.startsWith('/') &&
    !/[\x00-\x1f\x7f-\x9f]/.test(value) &&
    wire.bytes(value) <= 4096
  )
}
function tty(value: unknown) {
  return (
    value === null ||
    (typeof value === 'string' &&
      /^\/dev\/(?:pts\/[0-9]{1,10}|tty[\w-]{1,32})$/.test(value))
  )
}
function neighbor(data: Record<string, unknown>) {
  const from = data.from
  return (
    exact(from, 'id', 'tab') &&
    id(from.id) &&
    id(from.tab) &&
    typeof data.direction === 'string' &&
    ['up', 'down', 'right', 'left'].includes(data.direction)
  )
}
function validate(value: unknown): asserts value is PaneRequest {
  if (
    exact(value, 'id', 'method', 'params', 'caller') &&
    id(value.id) &&
    exact(value.caller, 'pid', 'cwd') &&
    wire.integer(value.caller.pid) &&
    value.caller.pid > 0 &&
    value.caller.pid <= 0x7fffffff &&
    directory(value.caller.cwd)
  ) {
    const p = value.params
    switch (value.method) {
      case 'hello':
        if (exact(p, 'protocol') && p.protocol === 1) return
        break
      case 'getCurrentPane':
        if (exact(p, 'tty', 'cwd') && tty(p.tty) && directory(p.cwd)) return
        break
      case 'listPanes':
        if (exact(p, 'tty') && tty(p.tty)) return
        break
      case 'focusPane':
      case 'pasteKey':
        if (exact(p, 'pane') && id(p.pane)) return
        break
      case 'sendText':
        if (
          exact(p, 'pane', 'text') &&
          id(p.pane) &&
          wire.isLinearText(p.text) &&
          p.text.isWellFormed() &&
          wire.bytes(p.text) <= 16384
        )
          return
        break
      case 'neighbor':
        if (exact(p, 'from', 'direction') && neighbor(p)) return
        break
      case 'split':
        if (
          exact(p, 'from', 'direction', 'size', 'command', 'tty') &&
          neighbor(p) &&
          tty(p.tty) &&
          (p.size === null ||
            (typeof p.size === 'number' && p.size >= 0.2 && p.size <= 0.95))
        ) {
          wire.validateArgv(p.command)
          return
        }
    }
  }
  throw new PaneRefusal('Invalid pane request')
}

const limit = 32768
function accept(
  socket: Socket,
  run: (message: PaneRequest, signal: AbortSignal) => Promise<object>,
) {
  const cancel = new AbortController()
  let done = false
  let token = ''
  let used = 0
  const pending = Buffer.allocUnsafe(limit)
  function revoke() {
    cancel.abort()
    socket.destroy()
  }
  const alarm = setTimeout(revoke, 6500)
  socket.once('close', () => {
    clearTimeout(alarm)
    cancel.abort()
  })
  socket.on('error', () => socket.destroy())
  function refuse(message: string) {
    socket.end(JSON.stringify({ id: token, error: { message } }) + '\n')
  }
  socket.on('data', async (chunk: Buffer) => {
    if (done) return
    if (chunk.length + used > limit) {
      done = true
      return refuse('Pane request too large')
    }
    const end = chunk.indexOf(10)
    used += chunk.copy(pending, used)
    if (end < 0) return
    done = true
    if (end !== chunk.length - 1) return refuse('Expected one request')
    try {
      const data = new TextDecoder('utf-8', { fatal: true }).decode(
        pending.subarray(0, used),
      )
      const message: unknown = JSON.parse(data)
      if (
        wire.isRecord(message) &&
        typeof message.id === 'string' &&
        id(message.id)
      )
        token = message.id
      validate(message)
      const result = await run(message, cancel.signal)
      if (socket.destroyed) return
      const reply = JSON.stringify({ id: token, result }) + '\n'
      if (wire.bytes(reply) > limit) return refuse('Pane reply too large')
      socket.end(reply)
    } catch (error) {
      if (!socket.destroyed)
        refuse(
          error instanceof PaneRefusal ? error.message : 'Pane request failed',
        )
    }
  })
  return revoke
}

export async function servePane(
  root: string,
  run: (request: PaneRequest, signal: AbortSignal) => Promise<object>,
) {
  const path = join(root, randomUUID() + '.sock')
  const owner = process.getuid?.()
  function check(listening: boolean) {
    for (const entry of listening ? [root, path] : [root]) {
      const info = lstatSync(entry)
      const folder = entry === root
      if (
        owner === undefined ||
        owner !== process.geteuid?.() ||
        info.uid !== owner ||
        realpathSync(entry) !== entry ||
        !(folder ? info.isDirectory() : info.isSocket()) ||
        (info.mode & 0o777) !== (folder ? 0o700 : 0o600)
      )
        throw Error('Expected private pane endpoint')
    }
  }
  check(false)
  if (Buffer.byteLength(path) > 100) throw Error('Pane socket path too long')
  const sockets = new Map<Socket, () => void>()
  const server = createServer((socket) => {
    try {
      check(true)
    } catch {
      return socket.destroy()
    }
    sockets.set(socket, accept(socket, run))
    socket.once('close', () => sockets.delete(socket))
  })
  server.maxConnections = 8
  await once(server.listen(path), 'listening')
  let closing: Promise<void> | undefined
  function close() {
    return (closing ??= new Promise<void>((resolve) => {
      server.close(() => resolve())
      for (const revoke of sockets.values()) revoke()
    }))
  }
  server.on('error', () => {
    void close()
  })
  try {
    chmodSync(path, 0o600)
    check(true)
  } catch (error) {
    await close()
    throw error
  }
  return { path, close }
}
