// Copied alongside the generated, integrity-pinned loader.
import { unlock } from './identity.mjs'
import { join } from './netbird.mjs'

let peer,
  next = 0
const sockets = new Map()
const listeners = new Map()
let ports = []
async function handle(method, args) {
  if (method === 'join') {
    const [config] = args
    const vault = config.identity ? await unlock(config) : undefined
    ports = config.listenPorts ?? []
    peer = await join(
      config.managementURL,
      config.setupKey ?? '',
      vault?.privateKey ?? '',
      config.deviceLogin
        ? (url, code, expiresIn) =>
            self.postMessage({ auth: { url, code, expiresIn } })
        : null,
      ports.length > 0,
    )
    if (vault?.save) await vault.save(await peer.identity())
    return
  }
  if (method === 'listen') {
    const [port] = args
    if (!ports.includes(port)) throw Error()
    listeners.set(port, await peer.listen(port))
    return
  }
  if (method === 'unlisten') {
    const [port] = args
    listeners.get(port)?.close()
    listeners.delete(port)
    return
  }
  if (method === 'dial' || method === 'accept') {
    const socket =
      method === 'dial'
        ? await peer.dial(...args)
        : await listeners.get(args[0]).accept()
    sockets.set(++next, socket)
    return next
  }
  if (['read', 'write', 'end', 'close'].includes(method)) {
    const [key, bytes] = args
    const socket = sockets.get(key)
    if (method === 'close') sockets.delete(key)
    return socket[method](bytes)
  }
  if (
    ['lookup', 'resolve', 'ping', 'status', 'stop', 'selectExit'].includes(
      method,
    )
  )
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
      e?.code === 'IDENTITY'
        ? 'IDENTITY'
        : e === 'NB_DEVICE'
          ? 'DEVICE'
          : e === 'NB_REJECTED'
            ? 'REJECTED'
            : e === 'NB_NXDOMAIN'
              ? 'ENOTFOUND'
              : method === 'join'
                ? 'START'
                : 'IO'
    self.postMessage({ id, error })
  }
}
