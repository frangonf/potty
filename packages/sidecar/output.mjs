import wire from '../protocol/wire.cjs'
/** @import { Socket } from 'node:net' */
const { MAX_FRAME_BYTES, MAX_REQUEST_BYTES, bytes } = wire

// Bound user-space output to one written frame plus one replaceable snapshot.
/** @param {Socket} stream */
export function createOutput(stream) {
  let blocked = false
  /** @type {object | null} */
  let pending = null
  /** @type {{ message: object, resolve: () => void } | null} */
  let completion = null
  /** @param {object} message */
  function send(message) {
    if (stream.destroyed || stream.writableEnded) return false
    const frame = JSON.stringify(message) + '\n'
    const size = bytes(frame)
    if (
      size > MAX_FRAME_BYTES ||
      stream.writableLength + size > MAX_FRAME_BYTES + MAX_REQUEST_BYTES
    ) {
      stream.destroy()
      pending = null
      return false
    }
    blocked = !stream.write(frame) || blocked
    return true
  }
  /** @param {object} message */
  function snapshot(message) {
    if (blocked) pending = message
    else send(message)
  }
  function flush() {
    if (blocked) return
    if (pending) {
      const latest = pending
      pending = null
      send(latest)
    }
    if (!blocked && completion) {
      const { message, resolve } = completion
      completion = null
      send(message)
      resolve()
    }
  }
  function clear() {
    pending = null
    completion?.resolve()
    completion = null
  }
  stream.on('drain', () => {
    blocked = false
    flush()
  })
  stream.on('close', clear)
  return {
    send,
    snapshot,
    clear,
    /**
     * @param {object} message
     * @returns {Promise<void>}
     */
    finish(message) {
      if (stream.destroyed) return Promise.resolve()
      return new Promise((resolve) => {
        completion = { message, resolve }
        flush()
      })
    },
  }
}
