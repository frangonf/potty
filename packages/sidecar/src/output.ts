import wire from '../../protocol/src/wire.ts'
import type { Socket } from 'node:net'

const { MAX_FRAME_BYTES, MAX_REQUEST_BYTES, bytes } = wire

// Bound user-space output to one written frame plus one replaceable snapshot.

export function createOutput(stream: Socket) {
  let blocked = false

  let pending: object | null = null

  let completion: { message: object; resolve: () => void } | null = null

  function send(message: object) {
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

  function snapshot(message: object) {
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

    finish(message: object): Promise<void> {
      if (stream.destroyed) return Promise.resolve()
      return new Promise((resolve) => {
        completion = { message, resolve }
        flush()
      })
    },
  }
}
