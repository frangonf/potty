import { stdin, stdout } from 'node:process'
/** @import { Cell, ShellProfile, Snapshot } from '../../packages/protocol/src/index.ts' */
/** @import { Connection, Listener, Manager, OpenOptions } from '../../packages/sidecar/src/types.ts' */
/** @typedef {{ type: 'input' | 'paste', text: string } | { type: 'detach' }} Keystroke */

const esc = '\x1b['
export const safe = (/** @type {string} */ text) =>
  text.replace(/[\x00-\x1f\x7f-\x9f]/g, '')
/** @param {Cell} cell */
function style(cell) {
  const parts = [0]
  for (const [key, value] of /** @type {const} */ ([
    ['bold', 1],
    ['faint', 2],
    ['italic', 3],
    ['underline', 4],
    ['inverse', 7],
    ['strikethrough', 9],
  ]))
    if (cell[key]) parts.push(value)
  for (const [color, value] of /** @type {const} */ ([
    [cell.foreground, 38],
    [cell.background, 48],
  ]))
    if (color) {
      const n = parseInt(color.slice(1), 16)
      parts.push(value, 2, n >> 16, (n >> 8) & 255, n & 255)
    }
  return esc + parts.join(';') + 'm'
}
// Only emit SGR and positions constructed here. PTY text is untrusted.
/** @param {Snapshot} frame */
export function paint(frame) {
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
/** @param {(event: Keystroke) => void} send */
export function keyboard(send) {
  const start = esc + '200~',
    end = esc + '201~'
  let pending = '',
    pasting = false
  /** @type {NodeJS.Timeout | undefined} */
  let timer
  function flush() {
    clearTimeout(timer)
    if (pending && !pasting) {
      send({ type: 'input', text: pending })
      pending = ''
    }
  }
  return (/** @type {string} */ chunk) => {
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
/**
 * @param {Manager} manager
 * @param {string | undefined} id
 * @param {ShellProfile} profile
 * @param {OpenOptions} [options]
 */
export async function interactive(manager, id, profile, options = {}) {
  if (!stdin.isTTY || !stdout.isTTY)
    throw new Error('An interactive terminal is required')
  /** @type {Snapshot | null} */
  let latest = null
  /** @type {Connection | undefined} */
  let opened
  let blocked = false,
    ended = false,
    reason = '',
    code = 0
  const draw = () => {
    blocked = false
    if (ended || !latest) return
    const frame = latest
    latest = null
    if (!stdout.write(paint(frame))) {
      blocked = true
      stdout.once('drain', draw)
    }
  }
  /** @type {Listener} */
  const receive = (m) => {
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
  const detach = () => void session.detach()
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
    else if (!options.observe) session.send(m)
  })
  const input = (/** @type {string} */ data) => {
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
  if (reason) process.stderr.write(safe(reason) + '\n')
  process.exitCode = code
}
