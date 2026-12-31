import wire from '../../protocol/src/wire.ts'
import { MAX_RECIPE_BYTES, validateFiles } from '../../protocol/src/files.ts'
import { isStatus } from '../../netbird/src/replies.ts'
import type { GuestResults } from './types.ts'
import type { Event, Overview } from './index.ts'

function invalid(): never {
  throw Error('Invalid worker reply')
}
function done(value: unknown) {
  if (value !== undefined) invalid()
}
function named(value: unknown): value is Record<string, unknown> {
  return (
    wire.isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.name === 'string'
  )
}
function session(value: unknown) {
  return (
    named(value) &&
    wire.dimensions(value) &&
    (value.pid === null || wire.integer(value.pid)) &&
    typeof value.attached === 'boolean' &&
    wire.integer(value.observers) &&
    (value.task === undefined || typeof value.task === 'boolean')
  )
}
function history(value: unknown) {
  return (
    named(value) &&
    wire.integer(value.started) &&
    wire.integer(value.ended) &&
    wire.integer(value.exitCode) &&
    (value.signal === undefined || wire.integer(value.signal)) &&
    (value.captured === undefined || value.captured === true)
  )
}
function overview(value: unknown): value is Overview {
  return (
    wire.isRecord(value) &&
    value.mode === 'guest' &&
    typeof value.project === 'string' &&
    Array.isArray(value.sessions) &&
    value.sessions.every(session) &&
    (value.history === undefined ||
      (Array.isArray(value.history) && value.history.every(history))) &&
    (value.sessionLimit === undefined || wire.integer(value.sessionLimit))
  )
}
export const replies: {
  [M in keyof GuestResults]: (value: unknown) => GuestResults[M]
} = {
  boot(value) {
    if (value === undefined) return
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) invalid()
    return value
  },
  command(value) {
    if (!wire.isRecord(value)) invalid()
    const { ordinal, exitCode, cwd, ambiguous, transcript } = value
    if (
      !wire.integer(ordinal) ||
      ordinal < 1 ||
      !wire.integer(exitCode) ||
      exitCode < 0 ||
      exitCode > 255 ||
      typeof cwd !== 'string' ||
      !cwd.startsWith('/') ||
      cwd.length > 4096 ||
      /[\x00-\x1f\x7f-\x9f]/.test(cwd) ||
      !cwd.isWellFormed() ||
      typeof ambiguous !== 'boolean' ||
      (ambiguous && transcript !== null)
    )
      invalid()
    wire.validateTranscript(transcript)
    if (transcript && !transcript.text.isWellFormed()) invalid()
    return { ordinal, exitCode, cwd, ambiguous, transcript }
  },
  pairIroh: done,
  serveApp: done,
  resetApp: done,
  reviewReset: done,
  reviewRestart(value) {
    if (value === 'unavailable') return 'unavailable' as const
    done(value)
  },
  reviewEgress: done,
  reviewServe: done,
  reviewServePort: done,
  reviewReleasePort: done,
  reviewUnavailable(value) {
    if (
      !Array.isArray(value) ||
      value.length > 8 ||
      new Set(value).size !== value.length ||
      [...value].some(
        (name) =>
          typeof name !== 'string' ||
          !/^[a-z][a-z0-9-]{0,31}$/.test(name) ||
          Object.hasOwn(Object.prototype, name),
      )
    )
      invalid()
    return value
  },
  reviewListPorts(value) {
    if (!Array.isArray(value) || value.length > 128) invalid()
    let last = 1023
    for (const port of value) {
      if (!Number.isInteger(port) || port <= last || port > 65535) invalid()
      last = port
    }
    return value
  },
  reviewSocket: done,
  reviewSocketClose: done,
  reviewWrite: done,
  reviewFiles(value) {
    validateFiles(value)
    return value
  },
  readWorkFiles(value) {
    validateFiles(value)
    return value
  },
  recipe(value) {
    if (
      !wire.isRecord(value) ||
      !wire.integer(value.exitCode) ||
      value.exitCode < 0 ||
      value.exitCode > 255 ||
      !(value.stdout instanceof Uint8Array) ||
      value.stdout.length > MAX_RECIPE_BYTES
    )
      invalid()
    return { exitCode: value.exitCode, stdout: value.stdout }
  },
  dispose: done,
  observeNetbird: done,
  selectNetbirdExit: done,
  send: done,
  commandInput(value) {
    if (typeof value !== 'boolean') invalid()
    return value
  },
  detach: done,
  open(value) {
    if (typeof value !== 'string' || !value) invalid()
    return value
  },
  setSessionLimit(value) {
    wire.validateSessionLimit(value)
    return value
  },
  list(value) {
    if (!overview(value)) invalid()
    if (value.sessionLimit !== undefined)
      wire.validateSessionLimit(value.sessionLimit)
    return value
  },
  netbirdStatus(value) {
    if (!isStatus(value)) invalid()
    return value
  },
}

export function isEvent(value: unknown): value is Event {
  if (!wire.isRecord(value)) return false
  switch (value.type) {
    case 'notice':
    case 'error':
      return typeof value.message === 'string'
    case 'exit':
      return (
        wire.integer(value.exitCode) &&
        (value.signal === undefined || wire.integer(value.signal)) &&
        (value.message === undefined || typeof value.message === 'string')
      )
    case 'ready':
      return (
        typeof value.sessionId === 'string' &&
        typeof value.name === 'string' &&
        wire.integer(value.pid) &&
        typeof value.readOnly === 'boolean' &&
        (value.shell === undefined ||
          (wire.isRecord(value.shell) &&
            typeof value.shell.executable === 'string'))
      )
    case 'snapshot':
      if (
        typeof value.sessionId !== 'string' ||
        !Number.isSafeInteger(value.sequence)
      )
        return false
      try {
        wire.validateSnapshot(value.snapshot)
        return true
      } catch {
        return false
      }
    default:
      return false
  }
}
