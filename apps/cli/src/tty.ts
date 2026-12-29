import { stdin, stdout } from 'node:process'
import type {
  Cell,
  ShellProfile,
  Snapshot,
} from '../../../packages/protocol/src/index.ts'
import type {
  Connection,
  Listener,
  Manager,
  OpenOptions,
} from '../../../packages/sidecar/src/types.ts'

type Keystroke = { type: 'input' | 'paste'; text: string } | { type: 'detach' }

const esc = '\x1b['
export const safe = (text: string) => text.replace(/[\x00-\x1f\x7f-\x9f]/g, '')

function style(cell: Cell) {
  const parts = [0]
  for (const [key, value] of [
    ['bold', 1],
    ['faint', 2],
    ['italic', 3],
    ['underline', 4],
    ['inverse', 7],
    ['strikethrough', 9],
  ] as const)
    if (cell[key]) parts.push(value)
  for (const [color, value] of [
    [cell.foreground, 38],
    [cell.background, 48],
  ] as const)
    if (color) {
      const n = parseInt(color.slice(1), 16)
      parts.push(value, 2, n >> 16, (n >> 8) & 255, n & 255)
    }
  return esc + parts.join(';') + 'm'
}
// Only emit SGR and positions constructed here. PTY text is untrusted.

export function paint(frame: Snapshot) {
  let out = esc + '?25l' + esc + '0m' + esc + '2J',
    row = -1,
    col = -1,
    last = ''
  for (const cell of frame.cells) {
    if (!cell.width || cell.invisible) continue
    if (row !== cell.row || col !== cell.col)
      out += esc + (cell.row + 1) + ';' + (cell.col + 1) + 'H'
    const next = style(cell)
    if (next !== last) out += next
    last = next
    row = cell.row
    col = cell.col + cell.width
    out += safe(cell.text)
  }
  out += esc + '0m'
  if (frame.cursorVisible)
    out +=
      esc +
      (frame.cursorRow + 1) +
      ';' +
      (frame.cursorCol + 1) +
      'H' +
      esc +
      '?25h'
  return out
}

export function keyboard(send: (event: Keystroke) => void) {
  const start = esc + '200~',
    end = esc + '201~'
  let pending = '',
    pasting = false

  let timer: NodeJS.Timeout | undefined
  function flush() {
    clearTimeout(timer)
    if (pending && !pasting) {
      send({ type: 'input', text: pending })
      pending = ''
    }
  }
  return (chunk: string) => {
    clearTimeout(timer)
    pending += chunk
    while (pending) {
      if (pasting) {
        const at = pending.indexOf(end)
        if (at === -1) {
          if (pending.length > 65536) throw new Error('Paste exceeds limit')
          return
        }
        const text = pending.slice(0, at)
        if (Buffer.byteLength(text) > 16384)
          throw new Error('Paste exceeds 16 KiB')
        send({ type: 'paste', text })
        pending = pending.slice(at + end.length)
        pasting = false
        continue
      }
      if (pending.startsWith(start)) {
        pasting = true
        pending = pending.slice(start.length)
        continue
      }
      if (start.startsWith(pending)) {
        timer = setTimeout(flush, 30)
        return
      }
      if (pending[0] === '\x1d') {
        pending = ''
        send({ type: 'detach' })
        return
      }
      let n = 1
      while (
        n < pending.length &&
        n < 4000 &&
        pending[n] !== '\x1b' &&
        pending[n] !== '\x1d'
      )
        n++
      if (/[\ud800-\udbff]/.test(pending.charAt(n - 1))) n++
      send({ type: 'input', text: pending.slice(0, n) })
      pending = pending.slice(n)
    }
  }
}

export async function interactive(
  manager: Manager,
  id: string | undefined,
  profile: ShellProfile,
  {
    waitForSnapshot = false,
    ...options
  }: OpenOptions & { waitForSnapshot?: boolean } = {},
) {
  if (!stdin.isTTY || !stdout.isTTY)
    throw new Error('An interactive terminal is required')

  let latest: Snapshot | null = null

  let opened: Connection | undefined
  let code: number | undefined
  let drawn = false,
    blocked = false,
    ended = false,
    reason = ''
  const draw = () => {
    blocked = false
    if (ended || !latest) return
    const frame = latest
    latest = null
    const ok = stdout.write(paint(frame))
    drawn = true
    if (!ok) {
      blocked = true
      stdout.once('drain', draw)
    }
  }

  const receive: Listener = (m) => {
    if (m.type === 'snapshot') {
      latest = m.snapshot
      if (opened && !blocked) draw()
    }
    if (m.type === 'exit') {
      code = m.signal ? 128 + m.signal : m.exitCode
      reason = m.message || ''
    }
    if (m.type === 'error') {
      reason = m.message
      code = 1
    }
    if (m.type === 'notice')
      process.stderr.write('\r\n' + safe(m.message) + '\r\n')
  }
  const session = await manager.open(receive, id, profile, options)
  opened = session
  const detach = () => {
    code ??= 0
    void session.detach()
  }
  const resize = () => {
    if (!options.observe)
      session.send({
        type: 'resize',
        cols: Math.min(240, Math.max(2, stdout.columns)),
        rows: Math.min(100, Math.max(2, stdout.rows)),
      })
  }
  const feed = keyboard((m) => {
    if (m.type === 'detach') detach()
    else if (!options.observe && (!waitForSnapshot || drawn)) session.send(m)
  })
  const input = (data: string) => {
    try {
      feed(data)
    } catch (error) {
      reason = error.message
      code = 1
      detach()
    }
  }
  const raw = stdin.isRaw
  try {
    stdin.setRawMode(true)
    stdin.setEncoding('utf8')
    stdin.on('data', input).once('end', detach)
    stdout.on('resize', resize)
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'])
      process.once(name, detach)
    stdout.write(esc + '?1049h' + esc + '?2004h')
    resize()
    draw()
    await session.closed
  } finally {
    ended = true
    stdin.off('data', input).off('end', detach).pause()
    stdin.setRawMode(raw)
    stdout.off('resize', resize).off('drain', draw)
    for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP'])
      process.off(name, detach)
    stdout.write(esc + '0m' + esc + '?25h' + esc + '?2004l' + esc + '?1049l')
    await session.detach()
  }
  if (code === undefined) throw Error('Session connection closed unexpectedly')
  if (reason) process.stderr.write(safe(reason) + '\n')
  process.exitCode = code
}
