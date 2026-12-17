// Copied alongside the generated, integrity-pinned loader.
import { unlock } from './identity.mjs'
import { join } from './netbird.mjs'

/** @import { Socket } from './index.mjs' */
/** @import { EnrollmentConfig, GoListener, GoPeer } from './peer.ts' */
// TypeScript's DOM library describes a page, where postMessage takes an origin.
const page = /** @type {Pick<Worker, 'postMessage'>} */ (
  /** @type {unknown} */ (self)
)
/** @type {GoPeer} */
let peer
let next = 0
/** @type {Map<number, Socket>} */
const sockets = new Map()
/** @type {Map<number, GoListener>} */
const listeners = new Map()
/** @type {number[]} */
let ports = []
/**
 * @param {string} method
 * @param {any[]} args Posted by the driver, which checks them first.
 */
async function handle(method, args) {
  if (method === 'join') {
    const config = /** @type {EnrollmentConfig} */ (args[0])
    const vault = config.identity
      ? await unlock({ ...config, identity: config.identity })
      : undefined
    ports = config.listenPorts ?? []
    peer = await join(
      config.managementURL,
      config.setupKey ?? '',
      vault?.privateKey ?? '',
      config.deviceLogin
        ? (/** @type {string} */ url, code, expiresIn) =>
            page.postMessage({ auth: { url, code, expiresIn } })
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
        ? await peer.dial(args[0], args[1], args[2])
        : await /** @type {GoListener} */ (listeners.get(args[0])).accept()
    sockets.set(++next, socket)
    return next
  }
  if (['read', 'write', 'end', 'close'].includes(method)) {
    const [key, bytes] = args
    const socket = /** @type {Socket} */ (sockets.get(key))
    if (method === 'close') sockets.delete(key)
    return socket[/** @type {keyof Socket} */ (method)](bytes)
  }
  if (
    ['lookup', 'resolve', 'ping', 'status', 'stop', 'selectExit'].includes(
      method,
    )
  )
    return /** @type {Record<string, any>} */ (peer)[method](...args)
  throw Error('Unknown operation')
}
self.onmessage = async ({ data: { id, method, args } }) => {
  try {
    const value = await handle(method, args)
    page.postMessage(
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
    page.postMessage({ id, error })
  }
}
