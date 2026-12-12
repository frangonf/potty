// Copied alongside the generated, integrity-pinned loader.
import { join } from './netbird.mjs'

let peer,
  next = 0
const sockets = new Map()
async function handle(method, args) {
  if (method === 'join') {
    const [{ managementURL, setupKey }] = args
    peer = await join(managementURL, setupKey)
    return
  }
  if (method === 'dial') {
    const socket = await peer.dial(...args)
    sockets.set(++next, socket)
    return next
  }
  if (['read', 'write', 'end', 'close'].includes(method)) {
    const [key, bytes] = args
    const socket = sockets.get(key)
    if (method === 'close') sockets.delete(key)
    return socket[method](bytes)
  }
  if (['lookup', 'resolve', 'ping', 'status', 'stop'].includes(method))
    return peer[method](...args)
  throw Error('Unknown operation')
}
self.onmessage = async ({ data: { id, method, args } }) => {
  try {
    const value = await handle(method, args)
    self.postMessage(
      { id, value },
      value instanceof Uint8Array ? [value.buffer] : [],
    )
  } catch (e) {
    const error =
      e === 'NB_REJECTED'
        ? 'REJECTED'
        : e === 'NB_NXDOMAIN'
          ? 'ENOTFOUND'
          : method === 'join'
            ? 'START'
            : 'IO'
    self.postMessage({ id, error })
  }
}
