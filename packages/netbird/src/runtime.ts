// Copied alongside the generated, integrity-pinned loader.
import { unlock } from './identity.ts'
import { join } from './netbird.mjs'

import type { Socket } from '../index.mjs'

import type { EnrollmentConfig, GoListener, GoPeer } from './peer.ts'

// TypeScript's DOM library describes a page, where postMessage takes an origin.
const page = self as unknown as Pick<Worker, 'postMessage'>

let peer: GoPeer
let next = 0

const sockets: Map<number, Socket> = new Map()

const listeners: Map<number, GoListener> = new Map()

let ports: number[] = []

async function handle(method: string, args: any[]) {
  if (method === 'join') {
    const config = args[0] as EnrollmentConfig
    const vault = config.identity
      ? await unlock({ ...config, identity: config.identity })
      : undefined
    ports = config.listenPorts ?? []
    peer = await join(
      config.managementURL,
      config.setupKey ?? '',
      vault?.privateKey ?? '',
      config.deviceLogin
        ? (url: string, code, expiresIn) =>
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
        : await (listeners.get(args[0]) as GoListener).accept()
    sockets.set(++next, socket)
    return next
  }
  if (['read', 'write', 'end', 'close'].includes(method)) {
    const [key, bytes] = args
    const socket = sockets.get(key) as Socket
    if (method === 'close') sockets.delete(key)
    return socket[method as keyof Socket](bytes)
  }
  if (
    ['lookup', 'resolve', 'ping', 'status', 'stop', 'selectExit'].includes(
      method,
    )
  )
    return (peer as Record<string, any>)[method](...args)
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
