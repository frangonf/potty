import wire from '../protocol/wire.cjs'
/** @import { Action, Channel, Listener, OpenOptions, Overview, SessionInfo } from './index.mjs' */
/** @import { GuestPty, ProviderOptions, SessionEvent, Viewer } from './types.ts' */
/** @import { Terminal } from '../sidecar/src/types.ts' */
/** @typedef {{ attach(observe: boolean, receive: Listener): Channel, info(): SessionInfo, close(): Promise<void> }} Session */

/** @param {ProviderOptions} options */
export function ptyProvider({
  spawn,
  createTerminal,
  project,
  shutdown,
  sessionLimit = wire.DEFAULT_SESSION_LIMIT,
}) {
  wire.validateSessionLimit(sessionLimit)
  /** @type {NonNullable<Overview['history']>} */
  const history = []
  /** @type {Map<string, Session>} */
  const all = new Map()
  let disposed = false,
    starting = 0
  /**
   * @param {{ cols: number, rows: number, argv?: string[] }} options
   * @returns {Promise<{ vt: Terminal, pty: GuestPty }>}
   */
  async function launch({ cols, rows, argv }) {
    const vt = createTerminal({ cols, rows, scrollbackLimit: 2000 })
    /** @type {GuestPty | undefined} */
    let pty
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
  /** @param {Pick<OpenOptions, 'argv' | 'name'>} options */
  async function create({ argv, name: label }) {
    if (argv !== undefined) wire.validateArgv(argv)
    if (label !== undefined)
      wire.validateRequest({ type: 'rename', name: label })
    if (all.size + starting >= sessionLimit)
      throw Error('Session limit reached')
    starting++
    const started = Date.now()
    const id = uniqueId()
    const size = { cols: 80, rows: 24 }
    const { vt, pty } = await launch({ ...size, argv }).finally(() => {
      starting--
    })
    /** @type {Set<Viewer>} */
    const viewers = new Set()
    /** @type {Viewer | null} */
    let owner = null
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer
    const program = argv?.[0]?.split('/').pop()?.slice(0, 64)
    let seq = 0,
      pending = 0,
      name = label || (program ?? 'Shell ' + id.slice(0, 5))
    /** @returns {SessionInfo} */
    function info() {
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
    /** @param {SessionEvent} event */
    function emit(event) {
      const message = { ...event, sessionId: id }
      for (const peer of [...viewers]) peer.receive(message)
    }
    function frame() {
      clearTimeout(timer)
      timer = undefined
      if (!viewers.size) return
      const snapshot = vt.snapshot()
      wire.validateSnapshot(snapshot)
      emit({ type: 'snapshot', sequence: ++seq, snapshot })
    }
    function schedule() {
      if (!timer && viewers.size)
        timer = setTimeout(() => {
          try {
            frame()
          } catch (e) {
            fail(e)
          }
        }, 25)
    }
    /** @param {Extract<SessionEvent, { type: 'exit' | 'error' }> | { type: 'error', message: string }} event */
    function finish(event) {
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
    /** @param {Error} e */
    function fail(e) {
      if (!all.has(id)) return
      void pty.close().catch(() => {})
      finish({ type: 'error', message: e.message })
    }
    /** @param {Uint8Array | string | undefined} bytes */
    function write(bytes) {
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
    /** @param {Action} m */
    function input(m) {
      wire.validateRequest(m)
      if (
        m.type === 'input' ||
        m.type === 'paste' ||
        (m.type === 'key' && m.action !== 'release')
      )
        vt.bottom()
      switch (m.type) {
        case 'key':
          write(vt.encodeKey(m.code, m.mods, m.text, m.action))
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
          if (size.cols === m.cols && size.rows === m.rows) return true
          size.cols = m.cols
          size.rows = m.rows
          pty.resize(m.cols, m.rows)
          vt.resize(m.cols, m.rows)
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
    /**
     * @param {boolean} observe
     * @param {Listener} receive
     * @returns {Channel}
     */
    function attach(observe, receive) {
      if (!all.has(id)) throw Error('Session has exited')
      if (!observe && owner) throw Error('Session already controlled')
      if (viewers.size >= 8) throw Error('Too many viewers')
      const peer = { receive }
      if (!observe) owner = peer
      viewers.add(peer)
      function detach() {
        viewers.delete(peer)
        if (owner === peer) owner = null
      }
      try {
        const ready = {
          type: /** @type {const} */ ('ready'),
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
    /** @type {Session} */
    const session = { attach, info, close: () => pty.close() }
    all.set(id, session)
    const ended = pty.ended
    ended.catch(fail)
    async function pump() {
      for await (const data of pty.output) {
        if (!all.has(id)) return
        vt.feed(data)
        write(vt.readReplies())
        schedule()
      }
      const result = await ended
      if (!all.has(id)) return
      frame()
      finish(
        result.type === 'exit'
          ? { type: 'exit', exitCode: result.code }
          : { type: 'error', message: 'PTY closed' },
      )
    }
    void pump().catch(fail)
    return session
  }
  return {
    /** @param {number} limit */
    async setSessionLimit(limit) {
      if (disposed) throw Error('Workspace closed')
      wire.validateSessionLimit(limit)
      sessionLimit = limit
      return limit
    },
    /** @returns {Promise<Overview>} */
    async list() {
      return {
        mode: 'guest',
        sessionLimit,
        project,
        sessions: [...all.values()].map((s) => s.info()),
        history: history.slice(),
      }
    },
    /**
     * @param {OpenOptions} options
     * @param {Listener} receive
     */
    async open({ sessionId, observe = false, ...options }, receive) {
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
      await Promise.allSettled([...all.values()].map((s) => s.close()))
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
