// Prototype wire helpers. No Node or host APIs.
const VERSION = 3
const MAX_STARTUP_BYTES = 256 * 1024
const MAX_REQUEST_BYTES = 65536
// A 240×100 grid with every style enabled takes ~4.75 MB before graphemes.
// Reserve room for the manager to add its sequence, session ID and newline.
const MAX_WORKER_FRAME_BYTES = 8 * 1024 * 1024
const MAX_FRAME_BYTES = MAX_WORKER_FRAME_BYTES + 256
const encoder = new TextEncoder()
const bytes = (text) => encoder.encode(text).length
const dimensions = (m) =>
  Number.isInteger(m.cols) &&
  m.cols >= 2 &&
  m.cols <= 240 &&
  Number.isInteger(m.rows) &&
  m.rows >= 2 &&
  m.rows <= 100

function validateProfile(p) {
  if (
    !p ||
    typeof p !== 'object' ||
    Array.isArray(p) ||
    !['user', 'clean'].includes(p.mode) ||
    Object.keys(p).some((key) => !['mode', 'executable'].includes(key))
  )
    throw new Error('Invalid shell profile')
  if (
    p.executable !== undefined &&
    (p.mode === 'clean' ||
      typeof p.executable !== 'string' ||
      !p.executable.startsWith('/') ||
      p.executable.includes('\0') ||
      bytes(p.executable) > 4096)
  )
    throw new Error('Invalid shell profile executable')
}

function validateRequest(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m))
    throw new Error('Invalid request')
  const fields = {
    hello: ['type', 'version', 'vault', 'runId'],
    spawn: ['type', 'cols', 'rows', 'profile'],
    attach: ['type', 'sessionId'],
    list: ['type'],
    detach: ['type'],
    kill: ['type'],
    input: ['type', 'text'],
    resize: ['type', 'cols', 'rows'],
  }[m.type]
  if (!fields || Object.keys(m).some((k) => !fields.includes(k)))
    throw new Error('Invalid request')
  if (
    m.type === 'hello' &&
    (!Number.isInteger(m.version) ||
      typeof m.vault !== 'string' ||
      typeof m.runId !== 'string')
  )
    throw new Error('Invalid handshake')
  if (['spawn', 'resize'].includes(m.type) && !dimensions(m))
    throw new Error('Invalid dimensions')
  if (m.type === 'spawn' && m.profile !== undefined) validateProfile(m.profile)
  if (
    m.type === 'attach' &&
    (typeof m.sessionId !== 'string' || !/^[a-f0-9-]{36}$/.test(m.sessionId))
  )
    throw new Error('Invalid session ID')
  if (
    m.type === 'input' &&
    (typeof m.text !== 'string' || bytes(m.text) > 16384)
  )
    throw new Error('Input size limit exceeded')
}

function validateSnapshot(s) {
  const index = (v, max) => Number.isInteger(v) && v >= 0 && v < max
  if (
    !s ||
    !dimensions(s) ||
    !index(s.cursorRow, s.rows) ||
    !index(s.cursorCol, s.cols) ||
    typeof s.cursorVisible !== 'boolean' ||
    typeof s.isAltScreen !== 'boolean' ||
    !Array.isArray(s.visibleLines) ||
    s.visibleLines.length > s.rows ||
    s.visibleLines.some(
      (l) => !l || !index(l.row, s.rows) || typeof l.text !== 'string',
    ) ||
    !Array.isArray(s.cells) ||
    s.cells.length > s.cols * s.rows
  )
    throw new Error('Invalid snapshot')
  for (const c of s.cells) {
    if (
      !c ||
      !index(c.row, s.rows) ||
      !index(c.col, s.cols) ||
      typeof c.text !== 'string' ||
      !Number.isInteger(c.width) ||
      c.width < 0 ||
      c.width > 2
    )
      throw new Error('Invalid snapshot cell')
    for (const k of [
      'bold',
      'italic',
      'underline',
      'faint',
      'inverse',
      'invisible',
      'strikethrough',
    ])
      if (c[k] !== undefined && typeof c[k] !== 'boolean')
        throw new Error('Invalid snapshot style')
    for (const k of ['foreground', 'background'])
      if (
        c[k] !== undefined &&
        (typeof c[k] !== 'string' || !/^#[a-f0-9]{6}$/i.test(c[k]))
      )
        throw new Error('Invalid snapshot color')
  }
}

function lineReader(limit, receive) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let pending = '',
    size = 0
  return {
    write(chunk) {
      const text = decoder.decode(chunk, { stream: true })
      const parts = text.split('\n')
      for (let i = 0; i < parts.length; i++) {
        size += bytes(parts[i])
        if (size > limit) throw new Error('Frame size limit exceeded')
        pending += parts[i]
        if (i < parts.length - 1) {
          const message = JSON.parse(pending)
          pending = ''
          size = 0
          if (receive(message) === false) return
        }
      }
    },
    end() {
      if (decoder.decode() || pending) throw new Error('Truncated frame')
    },
  }
}
module.exports = {
  VERSION,
  MAX_STARTUP_BYTES,
  validateProfile,
  MAX_REQUEST_BYTES,
  MAX_WORKER_FRAME_BYTES,
  MAX_FRAME_BYTES,
  bytes,
  dimensions,
  validateRequest,
  validateSnapshot,
  lineReader,
}
