// Copied alongside the generated, integrity-pinned loader.
import { unlock } from './identity.ts'
import { join } from './netbird.mjs'

import type { Socket } from './index.ts'

import type { WorkerRequest, GoListener, GoPeer } from './peer.ts'

// TypeScript's DOM library describes a page, where postMessage takes an origin.
const page = self as unknown as Pick<Worker, 'postMessage'>

let peer: GoPeer
let releaseIdentity: (() => Promise<void>) | undefined
let next = 0

const sockets: Map<number, Socket> = new Map()

const listeners: Map<number, GoListener> = new Map()

let ports: number[] = []

async function stop() {
  // Never unlock a live peer. If graceful shutdown failed, the driver
  // terminates this worker and waits for the browser to drop the lock.
  const stopped = await peer.stop().catch(() => false)
  if (!stopped) throw Error('Peer did not stop')
  await releaseIdentity?.()
  releaseIdentity = undefined
}
async function handle({ method, args }: WorkerRequest) {
  if (method === 'join') {
    const config = args[0]
    const vault = config.identity
      ? await unlock({ ...config, identity: config.identity })
      : undefined
    ports = config.listenPorts ?? []
    releaseIdentity = vault?.release
    try {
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
    } catch (error) {
      await releaseIdentity?.()
      releaseIdentity = undefined
      throw error
    }
    try {
      if (vault?.save) await vault.save(await peer.identity())
    } catch (error) {
      // Registration succeeded, so stop the peer before giving up its key.
      await stop()
      throw error
    }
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
        : await listeners.get(args[0])?.accept()
    if (!socket) throw Error()
    sockets.set(++next, socket)
    return next
  }
  switch (method) {
    case 'read':
    case 'write':
    case 'end':
    case 'close': {
      const socket = sockets.get(args[0])
      if (!socket) throw Error()
      if (method === 'read') return socket.read()
      if (method === 'write') return socket.write(args[1])
      if (method === 'end') return socket.end()
      sockets.delete(args[0])
      return socket.close()
    }
    case 'lookup':
      return peer.lookup(...args)
    case 'resolve':
      return peer.resolve(...args)
    case 'ping':
      return peer.ping(...args)
    case 'status':
      return peer.status(...args)
    case 'selectExit':
      return peer.selectExit(...args)
    case 'stop':
      return stop()
    default:
      throw Error('Unknown operation')
  }
}
self.onmessage = async ({ data }: MessageEvent<WorkerRequest>) => {
  const { id, method } = data
  try {
    const value = await handle(data)
    page.postMessage(
      { id, value },
      value instanceof Uint8Array ? [value.buffer] : [],
    )
  } catch (e) {
    const error =
      releaseIdentity && (method === 'join' || method === 'stop')
        ? 'IO'
        : e?.code === 'IDENTITY'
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
