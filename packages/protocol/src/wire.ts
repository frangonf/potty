// Prototype wire helpers. No Node or host APIs.
// Validators take untrusted values. Their assertion types apply once they return.
import {
  imageWriter,
  imageReader,
  validateGraphics,
  MAX_UPLOAD,
} from './images.ts'
import type { Request, RequestFields, ShellProfile } from './index.ts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
}
function within(value: unknown, min: number, max: number): value is number {
  return integer(value) && value >= min && value <= max
}
function array(value: unknown): value is unknown[] {
  return Array.isArray(value)
}
const VERSION = 8
const DEFAULT_SESSION_LIMIT = 4
const MAX_SESSION_LIMIT = 8
const MAX_COMMANDS = 16

function validateSessionLimit(limit: unknown): asserts limit is number {
  if (!integer(limit) || limit < 1 || limit > MAX_SESSION_LIMIT)
    throw Error('Expected a session limit from 1 to ' + MAX_SESSION_LIMIT)
}
const MAX_STARTUP_BYTES = 256 * 1024
const MAX_REQUEST_BYTES = 65536
// A 240×100 grid with every style enabled takes ~4.75 MB before graphemes.
// Reserve room for the manager to add its sequence, session ID and newline.
const MAX_WORKER_FRAME_BYTES = 8 * 1024 * 1024
const MAX_FRAME_BYTES = MAX_WORKER_FRAME_BYTES + 256
const encoder = new TextEncoder()

const bytes = (text: string) => encoder.encode(text).length

function dimensions(
  m: unknown,
): m is Record<string, unknown> & import('./index.ts').Grid {
  return isRecord(m) && within(m.cols, 2, 240) && within(m.rows, 2, 100)
}

function validateProfile(p: unknown): asserts p is ShellProfile {
  if (
    !isRecord(p) ||
    (p.mode !== 'user' && p.mode !== 'clean') ||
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

function isLinearText(value: unknown): value is string {
  return (
    typeof value === 'string' && !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(value)
  )
}

function validateTranscript(
  value: unknown,
): asserts value is import('./index.ts').Transcript | null {
  if (value === null) return
  if (
    !isRecord(value) ||
    typeof value.truncated !== 'boolean' ||
    !isLinearText(value.text) ||
    value.text.length > TRANSCRIPT_LIMIT ||
    Object.keys(value).length !== 2
  )
    throw Error('Invalid task transcript')
}

function validateArgv(argv: unknown): asserts argv is [string, ...string[]] {
  if (
    !array(argv) ||
    !argv.length ||
    argv.length > 128 ||
    typeof argv[0] !== 'string' ||
    !argv[0].startsWith('/')
  )
    throw new Error('Invalid task arguments')
  for (const arg of argv)
    if (typeof arg !== 'string' || arg.includes('\0'))
      throw new Error('Invalid task arguments')
  if (bytes(JSON.stringify(argv)) > 16384)
    throw new Error('Invalid task arguments')
}
function validateReceiptId(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)
  )
    throw Error('Expected a lowercase receipt UUID')
}
// Every request type and the fields it may carry.

const requestFields: RequestFields = {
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
    'receiptId',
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
  mouse: ['type', 'x', 'y', 'pixelX', 'pixelY', 'button', 'action', 'mods'],
  scroll: ['type', 'delta'],
  resize: [
    'type',
    'cols',
    'rows',
    'cellWidth',
    'cellHeight',
    'foreground',
    'background',
    'visible',
  ],
}

function rgb(value: unknown) {
  return typeof value === 'string' && /^#[\da-fA-F]{6}$/.test(value)
}

const modifierKey = /^(?:Shift|Control|Alt)(?:Left|Right)$/

/** Shift-drag starts a selection even when the program requests all Kitty keys. */
function followsInput(m: Request) {
  return (
    m.type === 'input' ||
    m.type === 'paste' ||
    (m.type === 'key' && m.action !== 'release' && !modifierKey.test(m.code))
  )
}

function validateRequest(m: unknown): asserts m is Request {
  if (!isRecord(m)) throw new Error('Invalid request')
  if (typeof m.type !== 'string' || !Object.hasOwn(requestFields, m.type))
    throw new Error('Invalid request')
  const fields = requestFields[m.type as Request['type']]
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
  if (m.type === 'resize') {
    // Both PTYs store the total window dimensions in unsigned 16-bit fields.
    // Even the largest supported grid (240 x 100) must fit.
    if (
      (m.cellWidth !== undefined || m.cellHeight !== undefined) &&
      !(within(m.cellWidth, 1, 256) && within(m.cellHeight, 1, 256))
    )
      throw Error('Invalid cell dimensions')
    if (
      (m.foreground !== undefined || m.background !== undefined) &&
      !(rgb(m.foreground) && rgb(m.background))
    )
      throw Error('Invalid terminal colors')
    if (m.visible !== undefined && typeof m.visible !== 'boolean')
      throw Error('Invalid terminal visibility')
  }
  if (
    m.type === 'spawn' &&
    m.folder !== undefined &&
    (typeof m.folder !== 'string' ||
      bytes(m.folder) > 4096 ||
      m.folder.includes('\0') ||
      m.folder.split('/').some((v: string) => !v || v === '..' || v === '.'))
  )
    throw new Error('Invalid folder')
  if (
    m.type === 'spawn' &&
    m.scrollback !== undefined &&
    !within(m.scrollback, 0, 20000)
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
    if (m.receiptId !== undefined) {
      if (!m.argv) throw Error('Receipt requires an explicit task')
      validateReceiptId(m.receiptId)
    }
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

  if (['key', 'mouse'].includes(m.type) && !within(m.mods, 0, 7))
    throw new Error('Invalid modifiers')
  if (
    m.type === 'key' &&
    (typeof m.code !== 'string' ||
      !(
        modifierKey.test(m.code) ||
        /^(?:Enter|Tab|Escape|Backspace|Arrow(?:Up|Down|Left|Right)|Home|End|Insert|Delete|PageUp|PageDown|F(?:[1-9]|1[0-9]|2[0-4])|Key[A-Z]|Digit[0-9]|Space|BracketLeft|BracketRight|Backquote|Backslash|Semicolon|Quote|Comma|Period|Slash|Minus|Equal)$/.test(
          m.code,
        )
      ) ||
      typeof m.action !== 'string' ||
      !['press', 'repeat', 'release'].includes(m.action) ||
      (m.text !== undefined &&
        (typeof m.text !== 'string' || Array.from(m.text).length !== 1)))
  )
    throw new Error('Invalid key')
  if (
    m.type === 'mouse' &&
    (!within(m.x, 0, 239) ||
      !within(m.y, 0, 99) ||
      ((m.pixelX !== undefined || m.pixelY !== undefined) &&
        !(
          within(m.pixelX, 0, 240 * 256 - 1) &&
          within(m.pixelY, 0, 100 * 256 - 1)
        )) ||
      typeof m.button !== 'string' ||
      typeof m.action !== 'string' ||
      !['none', 'left', 'middle', 'right', 'up', 'down'].includes(m.button) ||
      !['press', 'release', 'motion'].includes(m.action))
  )
    throw new Error('Invalid mouse')
  if (m.type === 'focus' && typeof m.focused !== 'boolean')
    throw new Error('Invalid focus')
  if (m.type === 'scroll' && !within(m.delta, -100, 100))
    throw new Error('Invalid scroll')
}

function validateCommands(commands: unknown) {
  if (
    !array(commands) ||
    commands.length > MAX_COMMANDS ||
    Object.keys(commands).length !== commands.length
  )
    throw Error('Invalid command history')
  let previous = 0
  for (const [index, command] of commands.entries()) {
    if (
      !isRecord(command) ||
      Object.keys(command).length !== 5 ||
      !within(command.ordinal, previous + 1, Number.MAX_SAFE_INTEGER) ||
      !within(command.startedAt, 0, Number.MAX_SAFE_INTEGER)
    )
      throw Error('Invalid command metadata')
    previous = command.ordinal
    const { outcome, endedAt, exitCode } = command
    if (outcome === 'running' || outcome === 'interrupted') {
      if (
        endedAt !== null ||
        exitCode !== null ||
        (outcome === 'running' && index !== commands.length - 1)
      )
        throw Error('Invalid unfinished command')
      continue
    }
    // Ghostty reports the OSC 133 status as a signed 32-bit integer.
    if (
      !within(endedAt, command.startedAt, Number.MAX_SAFE_INTEGER) ||
      !(
        (outcome === 'unknown' && exitCode === null) ||
        (outcome === 'succeeded' && exitCode === 0) ||
        (outcome === 'failed' &&
          within(exitCode, -2147483648, 2147483647) &&
          exitCode !== 0)
      )
    )
      throw Error('Invalid command result')
  }
}

function validateSnapshot(
  s: unknown,
): asserts s is import('./index.ts').Snapshot {
  const index = (v: unknown, max: number) => within(v, 0, max - 1)
  if (
    !isRecord(s) ||
    !dimensions(s) ||
    (s.mouseTracking !== undefined && typeof s.mouseTracking !== 'boolean') ||
    !index(s.cursorRow, s.rows) ||
    !index(s.cursorCol, s.cols) ||
    typeof s.cursorVisible !== 'boolean' ||
    typeof s.isAltScreen !== 'boolean' ||
    !array(s.visibleLines) ||
    s.visibleLines.length > s.rows ||
    !array(s.cells) ||
    s.cells.length > s.cols * s.rows
  )
    throw new Error('Invalid snapshot')
  if (s.graphics !== undefined) validateGraphics(s.graphics)
  if (s.commands !== undefined) validateCommands(s.commands)
  for (const line of s.visibleLines)
    if (
      !isRecord(line) ||
      !index(line.row, s.rows) ||
      typeof line.text !== 'string'
    )
      throw new Error('Invalid snapshot')
  for (const c of s.cells) {
    if (
      !isRecord(c) ||
      !index(c.row, s.rows) ||
      !index(c.col, s.cols) ||
      typeof c.text !== 'string' ||
      !within(c.width, 0, 2)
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

function lineReader(limit: number, receive: (message: unknown) => unknown) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let pending = '',
    size = 0
  return {
    write(chunk: Uint8Array) {
      const text = decoder.decode(chunk, { stream: true })
      const parts = text.split('\n')
      for (const [i, part] of parts.entries()) {
        size += bytes(part)
        if (size > limit) throw new Error('Frame size limit exceeded')
        pending += part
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
// Give assertion functions explicit property signatures for TypeScript callers.
const wire: {
  imageWriter: typeof imageWriter
  imageReader: typeof imageReader
  MAX_UPLOAD: typeof MAX_UPLOAD
  isRecord: typeof isRecord
  integer: typeof integer
  DEFAULT_SESSION_LIMIT: typeof DEFAULT_SESSION_LIMIT
  MAX_SESSION_LIMIT: typeof MAX_SESSION_LIMIT
  MAX_COMMANDS: typeof MAX_COMMANDS
  validateSessionLimit: typeof validateSessionLimit
  VERSION: typeof VERSION
  MAX_STARTUP_BYTES: typeof MAX_STARTUP_BYTES
  validateProfile: typeof validateProfile
  validateArgv: typeof validateArgv
  validateReceiptId: typeof validateReceiptId
  validateTranscript: typeof validateTranscript
  isLinearText: typeof isLinearText
  TRANSCRIPT_LIMIT: typeof TRANSCRIPT_LIMIT
  MAX_REQUEST_BYTES: typeof MAX_REQUEST_BYTES
  MAX_WORKER_FRAME_BYTES: typeof MAX_WORKER_FRAME_BYTES
  MAX_FRAME_BYTES: typeof MAX_FRAME_BYTES
  bytes: typeof bytes
  dimensions: typeof dimensions
  followsInput: typeof followsInput
  validateRequest: typeof validateRequest
  validateSnapshot: typeof validateSnapshot
  lineReader: typeof lineReader
} = {
  imageWriter,
  imageReader,
  MAX_UPLOAD,
  isRecord,
  integer,
  DEFAULT_SESSION_LIMIT,
  MAX_SESSION_LIMIT,
  MAX_COMMANDS,
  validateSessionLimit,
  VERSION,
  MAX_STARTUP_BYTES,
  validateProfile,
  validateArgv,
  validateReceiptId,
  validateTranscript,
  isLinearText,
  TRANSCRIPT_LIMIT,
  MAX_REQUEST_BYTES,
  MAX_WORKER_FRAME_BYTES,
  MAX_FRAME_BYTES,
  bytes,
  dimensions,
  followsInput,
  validateRequest,
  validateSnapshot,
  lineReader,
}
export default wire
