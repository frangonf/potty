// Prototype wire helpers. No Node or host APIs.
const VERSION = 6
const DEFAULT_SESSION_LIMIT = 4
const MAX_SESSION_LIMIT = 8
function validateSessionLimit(limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_SESSION_LIMIT)
    throw Error('Expected a session limit from 1 to ' + MAX_SESSION_LIMIT)
}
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

const TRANSCRIPT_LIMIT = 65536
function isLinearText(value) {
  return (
    typeof value === 'string' && !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(value)
  )
}
function validateTranscript(value) {
  if (value === null) return
  if (
    !value ||
    typeof value.truncated !== 'boolean' ||
    !isLinearText(value.text) ||
    value.text.length > TRANSCRIPT_LIMIT ||
    Object.keys(value).length !== 2
  )
    throw Error('Invalid task transcript')
}
function validateArgv(argv) {
  if (
    !Array.isArray(argv) ||
    !argv.length ||
    argv.length > 128 ||
    argv.some((v) => typeof v !== 'string' || v.includes('\0')) ||
    !argv[0].startsWith('/') ||
    bytes(JSON.stringify(argv)) > 16384
  )
    throw new Error('Invalid task arguments')
}
function validateRequest(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m))
    throw new Error('Invalid request')
  if (typeof m.type !== 'string') throw new Error('Invalid request')
  const fields = {
    hello: ['type', 'version', 'vault', 'runId'],
    spawn: [
      'type',
      'cols',
      'rows',
      'profile',
      'folder',
      'scrollback',
      'name',
      'argv',
      'capture',
    ],
    rename: ['type', 'name'],
    attach: ['type', 'sessionId'],
    observe: ['type', 'sessionId'],
    list: ['type'],
    setSessionLimit: ['type', 'limit'],
    transcript: ['type', 'sessionId'],
    shutdown: ['type'],
    detach: ['type'],
    kill: ['type'],
    input: ['type', 'text'],
    paste: ['type', 'text'],
    key: ['type', 'code', 'action', 'mods', 'text'],
    focus: ['type', 'focused'],
    mouse: ['type', 'x', 'y', 'button', 'action', 'mods'],
    scroll: ['type', 'delta'],
    resize: ['type', 'cols', 'rows'],
  }[m.type]
  if (!Array.isArray(fields) || Object.keys(m).some((k) => !fields.includes(k)))
    throw new Error('Invalid request')
  if (
    m.type === 'hello' &&
    (!Number.isInteger(m.version) ||
      typeof m.vault !== 'string' ||
      typeof m.runId !== 'string')
  )
    throw new Error('Invalid handshake')
  if (m.type === 'setSessionLimit') validateSessionLimit(m.limit)
  if (['spawn', 'resize'].includes(m.type) && !dimensions(m))
    throw new Error('Invalid dimensions')
  if (
    m.type === 'spawn' &&
    m.folder !== undefined &&
    (typeof m.folder !== 'string' ||
      bytes(m.folder) > 4096 ||
      m.folder.includes('\0') ||
      m.folder.split('/').some((v) => !v || v === '..' || v === '.'))
  )
    throw new Error('Invalid folder')
  if (
    m.type === 'spawn' &&
    m.scrollback !== undefined &&
    (!Number.isInteger(m.scrollback) ||
      m.scrollback < 0 ||
      m.scrollback > 20000)
  )
    throw new Error('Invalid scrollback')
  if (
    m.type === 'rename' &&
    (typeof m.name !== 'string' ||
      !m.name.trim() ||
      m.name.length > 64 ||
      /[\x00-\x1f\x7f]/.test(m.name))
  )
    throw new Error('Invalid name')
  if (m.type === 'spawn') {
    if (m.name !== undefined) validateRequest({ type: 'rename', name: m.name })
    if (m.argv !== undefined) validateArgv(m.argv)
    if (m.capture !== undefined && (m.capture !== true || !m.argv))
      throw Error('Capture requires an explicit task')
  }
  if (m.type === 'spawn' && m.profile !== undefined) validateProfile(m.profile)
  if (
    ['attach', 'observe', 'transcript'].includes(m.type) &&
    (typeof m.sessionId !== 'string' || !/^[a-f0-9-]{36}$/.test(m.sessionId))
  )
    throw new Error('Invalid session ID')
  if (
    ['input', 'paste'].includes(m.type) &&
    (typeof m.text !== 'string' || bytes(m.text) > 16384)
  )
    throw new Error('Input size limit exceeded')
  const within = (v, min, max) => Number.isInteger(v) && v >= min && v <= max
  if (['key', 'mouse'].includes(m.type) && !within(m.mods, 0, 7))
    throw new Error('Invalid modifiers')
  if (
    m.type === 'key' &&
    (typeof m.code !== 'string' ||
      !/^(?:Enter|Tab|Escape|Backspace|Arrow(?:Up|Down|Left|Right)|Home|End|Insert|Delete|PageUp|PageDown|F(?:[1-9]|1[0-9]|2[0-4])|Key[A-Z]|Digit[0-9]|Space|BracketLeft|BracketRight|Backquote|Backslash|Semicolon|Quote|Comma|Period|Slash|Minus|Equal)$/.test(
        m.code,
      ) ||
      !['press', 'repeat', 'release'].includes(m.action) ||
      (m.text !== undefined &&
        (typeof m.text !== 'string' || Array.from(m.text).length !== 1)))
  )
    throw new Error('Invalid key')
  if (
    m.type === 'mouse' &&
    (!within(m.x, 0, 239) ||
      !within(m.y, 0, 99) ||
      !['none', 'left', 'middle', 'right', 'up', 'down'].includes(m.button) ||
      !['press', 'release', 'motion'].includes(m.action))
  )
    throw new Error('Invalid mouse')
  if (m.type === 'focus' && typeof m.focused !== 'boolean')
    throw new Error('Invalid focus')
  if (m.type === 'scroll' && !within(m.delta, -100, 100))
    throw new Error('Invalid scroll')
}

function validateSnapshot(s) {
  const index = (v, max) => Number.isInteger(v) && v >= 0 && v < max
  if (
    !s ||
    !dimensions(s) ||
    (s.mouseTracking !== undefined && typeof s.mouseTracking !== 'boolean') ||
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
  DEFAULT_SESSION_LIMIT,
  MAX_SESSION_LIMIT,
  validateSessionLimit,
  VERSION,
  MAX_STARTUP_BYTES,
  validateProfile,
  validateArgv,
  validateTranscript,
  isLinearText,
  TRANSCRIPT_LIMIT,
  MAX_REQUEST_BYTES,
  MAX_WORKER_FRAME_BYTES,
  MAX_FRAME_BYTES,
  bytes,
  dimensions,
  validateRequest,
  validateSnapshot,
  lineReader,
}
