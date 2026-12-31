import wire from '../../protocol/src/wire.ts'
import type {
  Action,
  Channel,
  Listener,
  OpenOptions,
  Overview,
  SessionInfo,
} from './index.ts'

import type {
  GuestPty,
  ProviderOptions,
  SessionEvent,
  Viewer,
} from './types.ts'

import type { Terminal } from '../../sidecar/src/types.ts'

type Session = {
  attach(observe: boolean, receive: Listener): Channel
  info(): SessionInfo
  close(): Promise<void>
}

export function ptyProvider({
  spawn,
  createTerminal,
  filterOutput,
  project,
  shutdown,
  initialSize = { cols: 80, rows: 24 },
  sessionLimit = wire.DEFAULT_SESSION_LIMIT,
}: ProviderOptions) {
  wire.validateSessionLimit(sessionLimit)

  const history: NonNullable<Overview['history']> = []

  const all: Map<string, Session> = new Map()
  let disposed = false,
    starting = 0

  async function launch({
    cols,
    rows,
    argv,
  }: {
    cols: number
    rows: number
    argv?: string[]
  }): Promise<{ vt: Terminal; pty: GuestPty }> {
    const vt = createTerminal({ cols, rows, scrollbackLimit: 2000 })

    let pty: GuestPty | undefined
    try {
      pty = await spawn({ cols, rows, argv })
      if (disposed) throw Error('Workspace closed')
      return { vt, pty }
    } catch (e) {
      vt.dispose()
      await pty?.close()
      throw e
    }
  }

  async function create({
    argv,
    name: label,
  }: Pick<OpenOptions, 'argv' | 'name'>) {
    if (argv !== undefined) wire.validateArgv(argv)
    if (label !== undefined)
      wire.validateRequest({ type: 'rename', name: label })
    if (all.size + starting >= sessionLimit)
      throw Error('Session limit reached')
    starting++
    const started = Date.now()
    const id = uniqueId()
    const size = { ...initialSize }
    const { vt, pty } = await launch({ ...size, argv }).finally(() => {
      starting--
    })

    const viewers: Set<Viewer> = new Set()

    let owner: Viewer | null = null

    let timer: ReturnType<typeof setTimeout> | undefined
    let animating = false
    const program = argv?.[0]?.split('/').pop()?.slice(0, 64)
    let seq = 0,
      pending = 0,
      name = label || (program ?? 'Shell ' + id.slice(0, 5))

    function info(): SessionInfo {
      return {
        id,
        name,
        pid: pty.pid,
        task: !!argv,
        ...size,
        attached: !!owner,
        observers: viewers.size - Number(!!owner),
      }
    }

    function emit(event: SessionEvent) {
      const message = { ...event, sessionId: id }
      for (const peer of [...viewers]) peer.receive(message)
    }
    function frame(final = false) {
      clearTimeout(timer)
      timer = undefined
      animating = false
      if (!viewers.size) return
      if (!final && vt.held?.()) return schedule(16)
      const snapshot = vt.snapshot()
      wire.validateSnapshot(snapshot)
      emit({ type: 'snapshot', sequence: ++seq, snapshot })
      const delay = vt.nextFrame?.()
      if (!final && delay !== undefined) schedule(delay, true)
    }
    function schedule(delay = vt.hasImages?.() ? 16 : 25, animation = false) {
      if (!viewers.size) return
      // Ordinary PTY activity preempts a long animation gap.
      if (timer && (!animating || animation)) return
      clearTimeout(timer)
      animating = animation
      timer = setTimeout(
        () => {
          try {
            frame()
          } catch (e) {
            fail(e)
          }
        },
        Math.min(delay, 2147483647),
      )
    }

    function finish(
      event:
        | Extract<SessionEvent, { type: 'exit' | 'error' }>
        | { type: 'error'; message: string },
    ) {
      if (!all.delete(id)) return
      if (argv && event.type === 'exit') {
        history.unshift({
          id,
          started,
          name,
          ended: Date.now(),
          exitCode: event.exitCode,
        })
        if (history.length > 32) history.pop()
      }
      clearTimeout(timer)
      try {
        emit(event)
      } finally {
        viewers.clear()
        owner = null
        vt.dispose()
      }
    }

    function fail(e: Error) {
      if (!all.has(id)) return
      void pty.close().catch(() => {})
      finish({ type: 'error', message: e.message })
    }

    function write(bytes: Uint8Array | string | undefined) {
      if (!bytes?.length) return
      const n =
        typeof bytes === 'string'
          ? new TextEncoder().encode(bytes).length
          : bytes.length
      if (pending + n > 65536) throw Error('Input queue full')
      pending += n
      Promise.resolve(pty.write(bytes))
        .catch(fail)
        .finally(() => {
          pending -= n
        })
    }

    function input(m: Action) {
      wire.validateRequest(m)
      const follows = wire.followsInput(m)
      if (follows) vt.bottom()
      switch (m.type) {
        case 'key':
          write(vt.encodeKey(m.code, m.mods, m.text, m.action))
          // A modifier or release leaves the viewport alone. An unchanged
          // snapshot here would clear a Shift-drag selection on keyup.
          if (!follows) return true
          break
        case 'input':
          write(m.text)
          break
        case 'paste':
          if (vt.paste(m.text) === 'refused')
            emit({ type: 'notice', message: 'Paste refused' })
          break
        case 'focus':
          write(vt.focus(m.focused))
          break
        case 'mouse':
          if (m.x < size.cols && m.y < size.rows)
            write(
              vt.encodeMouse(m, {
                geometry: {
                  cellWidth: 1,
                  cellHeight: 1,
                  screenWidth: size.cols,
                  screenHeight: size.rows,
                },
              }),
            )
          break
        case 'resize':
          // Remounting a view at identical geometry must not trigger SIGWINCH
          // or cause an interactive shell to redraw over its existing output.
          if (
            !vt.configure(m, (pixels) => {
              if (pixels)
                pty.resize(m.cols, m.rows, pixels.width, pixels.height)
              else pty.resize(m.cols, m.rows)
            })
          )
            return true
          size.cols = m.cols
          size.rows = m.rows
          break
        case 'scroll':
          vt.scroll(m.delta)
          break
        case 'rename':
          name = m.name
          break
        case 'kill':
          void pty.close().catch(fail)
          return true
        default:
          return false
      }
      write(vt.readReplies())
      schedule()
      return true
    }

    function attach(observe: boolean, receive: Listener): Channel {
      if (!all.has(id)) throw Error('Session has exited')
      if (!observe && owner) throw Error('Session already controlled')
      if (viewers.size >= 8) throw Error('Too many viewers')
      const peer = { receive }
      if (!observe) owner = peer
      viewers.add(peer)
      function detach() {
        viewers.delete(peer)
        if (owner === peer) owner = null
        if (!viewers.size) {
          clearTimeout(timer)
          timer = undefined
          animating = false
        }
      }
      try {
        const ready = {
          type: 'ready' as const,
          sessionId: id,
          readOnly: observe,
          name,
          pid: pty.pid,
          shell: { executable: argv?.[0] || '/bin/sh' },
        }
        receive(ready)
        frame()
      } catch (e) {
        detach()
        throw e
      }
      return {
        id: uniqueId(),
        send(m) {
          if (owner !== peer) return false
          return input(m)
        },
        async detach() {
          detach()
        },
      }
    }

    const session: Session = { attach, info, close: () => pty.close() }
    all.set(id, session)
    const ended = pty.ended
    ended.catch(fail)
    function feed(data: Uint8Array) {
      vt.feed(data)
      write(vt.readReplies())
      schedule()
    }
    async function pump() {
      for await (const data of pty.output) {
        if (!all.has(id)) return
        if (filterOutput) filterOutput(data, feed, frame)
        else feed(data)
      }
      const result = await ended
      if (!all.has(id)) return
      frame(true)
      finish(
        result.type === 'exit'
          ? { type: 'exit', exitCode: result.code }
          : { type: 'error', message: 'PTY closed' },
      )
    }
    void pump().catch(fail)
    return session
  }
  async function closeSessions() {
    await Promise.allSettled([...all.values()].map((s) => s.close()))
  }
  return {
    closeSessions,
    async setSessionLimit(limit: number) {
      if (disposed) throw Error('Workspace closed')
      wire.validateSessionLimit(limit)
      sessionLimit = limit
      return limit
    },

    async list(): Promise<Overview> {
      return {
        mode: 'guest',
        sessionLimit,
        project,
        sessions: [...all.values()].map((s) => s.info()),
        history: history.slice(),
      }
    },

    async open(
      { sessionId, observe = false, ...options }: OpenOptions,
      receive: Listener,
    ) {
      if (disposed) throw Error('Workspace closed')
      if (observe && !sessionId) throw Error('Select a session to observe')
      if (typeof receive !== 'function') throw Error('Missing event listener')
      const s =
        sessionId === undefined ? await create(options) : all.get(sessionId)
      if (!s) throw Error('Unknown session')
      return s.attach(observe, receive)
    },
    async dispose() {
      if (disposed) return
      disposed = true
      await closeSessions()
      await shutdown?.()
    },
  }
}

function uniqueId() {
  if (crypto.randomUUID) return crypto.randomUUID()
  const b = crypto.getRandomValues(new Uint8Array(16))
  const digits = Array.from(b, (n, i) => {
    const value = i === 6 ? (n & 15) | 64 : i === 8 ? (n & 63) | 128 : n
    return value.toString(16).padStart(2, '0')
  }).join('')
  return [
    digits.slice(0, 8),
    digits.slice(8, 12),
    digits.slice(12, 16),
    digits.slice(16, 20),
    digits.slice(20),
  ].join('-')
}
