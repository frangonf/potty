import type { DeviceChallenge, NetbirdStatus } from '../types.mjs'
import type { PeerState, Results } from './peer.ts'
import { NetbirdError } from './errors.ts'

export function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
export function isChallenge(value: unknown): value is DeviceChallenge {
  return (
    record(value) &&
    typeof value.url === 'string' &&
    typeof value.code === 'string' &&
    typeof value.expiresIn === 'number' &&
    Number.isFinite(value.expiresIn)
  )
}
const strings = (value: unknown) =>
  value === undefined ||
  (Array.isArray(value) && value.every((item) => typeof item === 'string'))
const optionalText = (value: unknown) =>
  value === undefined || typeof value === 'string'
const state = (value: unknown) =>
  value === 'Connected' ||
  value === 'Connecting' ||
  value === 'Idle' ||
  value === 'Absent' ||
  value === 'Routed' ||
  value === 'No route'
function common(value: unknown): value is Record<string, unknown> {
  return (
    record(value) &&
    typeof value.ip === 'string' &&
    typeof value.name === 'string' &&
    typeof value.management === 'boolean' &&
    typeof value.signal === 'boolean' &&
    typeof value.synced === 'boolean' &&
    Number.isSafeInteger(value.peers) &&
    Number.isSafeInteger(value.connected) &&
    strings(value.subnets) &&
    (value.wasmBytes === undefined || Number.isSafeInteger(value.wasmBytes))
  )
}
export function isStatus(value: unknown): value is NetbirdStatus {
  if (!common(value)) return false
  const { ping, exitNode: exit, listening } = value
  return (
    (ping === null ||
      (record(ping) &&
        typeof ping.ip === 'string' &&
        state(ping.state) &&
        (ping.result === 'waiting' ||
          ping.result === 'unanswered' ||
          ping.result === 'reply' ||
          ping.result === 'failed'))) &&
    (exit === undefined ||
      (record(exit) &&
        (exit.ip === null || typeof exit.ip === 'string') &&
        typeof exit.dns === 'string' &&
        strings(exit.available) &&
        (exit.active === null || optionalText(exit.active)) &&
        (exit.choice === null || optionalText(exit.choice)))) &&
    (listening === undefined ||
      (Array.isArray(listening) && listening.every(Number.isSafeInteger)))
  )
}
function isPeer(value: unknown): value is PeerState {
  return (
    common(value) &&
    state(value.targetState) &&
    optionalText(value.exitID) &&
    optionalText(value.exitIP) &&
    strings(value.exits)
  )
}
function invalid(): never {
  throw new NetbirdError('IO')
}
function socket(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    invalid()
  return value
}
function text(value: unknown) {
  if (typeof value !== 'string') invalid()
  return value
}
// Go returns null for a successful void operation. JS returns undefined.
function done(value: unknown) {
  if (value != null) invalid()
}
export const replies: { [M in keyof Results]: (value: unknown) => Results[M] } =
  {
    join: done,
    listen: done,
    unlisten: done,
    selectExit: done,
    stop: done,
    write: done,
    end: done,
    close: done,
    accept: socket,
    dial: socket,
    lookup: text,
    resolve: text,
    read(value: unknown) {
      if (value !== null && !(value instanceof Uint8Array)) invalid()
      return value
    },
    ping(value: unknown) {
      if (typeof value !== 'boolean') invalid()
      return value
    },
    status(value: unknown) {
      if (!isPeer(value)) invalid()
      return value
    },
  }
