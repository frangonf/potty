import { NetbirdError } from './errors.ts'
import type { Socket } from '../index.mjs'

import type { EnrollmentConfig, Peer, WorkerReply } from './peer.ts'

import type { DeviceChallenge } from '../types.mjs'

// A Go runtime and its exported callbacks live for exactly one worker.
// Bound outstanding reads, writes and control requests across all consumers.

export function driver(
  url: URL,
  onFailure: (error: NetbirdError) => void,
  onAuth: ((request: DeviceChallenge) => void) | undefined,
): Peer & {
  start(config: EnrollmentConfig): Promise<void>
  terminate(error?: NetbirdError): void
} {
  const worker = new Worker(url, { type: 'module' })

  const pending: Map<number, PromiseWithResolvers<any>> = new Map()

  let failure: NetbirdError | undefined
  let next = 0
  function terminate(error = new NetbirdError('CLOSED')) {
    if (failure) return
    failure = error
    worker.terminate()
    for (const job of pending.values()) job.reject(error)
    pending.clear()
    onFailure(error)
  }
  worker.onerror = worker.onmessageerror = () =>
    terminate(new NetbirdError('START'))
  worker.onmessage = ({ data }) => {
    const { id, value, error, auth } = data as WorkerReply
    if (auth) {
      try {
        if (!onAuth) throw new NetbirdError('DEVICE')
        onAuth(auth)
      } catch {
        terminate(new NetbirdError('DEVICE'))
      }
      return
    }
    const job = pending.get(id)
    if (!job) return
    pending.delete(id)
    if (error) job.reject(new NetbirdError(error))
    else job.resolve(value)
  }

  async function rpc(method: string, ...args: unknown[]): Promise<any> {
    if (failure) throw failure
    if (pending.size >= 512 && !['stop', 'close'].includes(method))
      throw new NetbirdError('BUSY')
    const id = ++next
    const job = Promise.withResolvers()
    pending.set(id, job)
    try {
      worker.postMessage({ method, id, args })
    } catch {
      pending.delete(id)
      throw new NetbirdError('IO')
    }
    return job.promise
  }

  function socket(id: number): Socket {
    return {
      read: () => rpc('read', id),
      write: (data) => rpc('write', id, data),
      end: () => rpc('end', id),
      close: () => {
        void rpc('close', id).catch(() => {})
      },
    }
  }
  return {
    start: (config) => rpc('join', config),
    listen: (port) => rpc('listen', port),
    accept: (port) => rpc('accept', port).then(socket),
    unlisten: (port) => rpc('unlisten', port),
    selectExit: (id) => rpc('selectExit', id),
    status: (target) => rpc('status', target),
    lookup: (name) => rpc('lookup', name),
    resolve: (name, dns) => rpc('resolve', name, dns),
    ping: (ip, timeout) => rpc('ping', ip, timeout),
    dial: (...args) => rpc('dial', ...args).then(socket),
    async stop() {
      const timer = setTimeout(() => terminate(), 3500)
      try {
        await rpc('stop')
      } catch {
      } finally {
        clearTimeout(timer)
        terminate()
      }
    },
    terminate,
  }
}
