import { fetchOver } from 'unkernel/web'
import { peerConnector } from './peer-connector.ts'
import { socketFlows } from '../../unkernel-netbird/src/flows.ts'
import { addressKind, allowedPorts } from '../../netbird/src/options.ts'
import {
  bodyBytes,
  maxActive,
  maxLifetime,
  requestInfo,
  reply,
  slots,
} from './connect-wire.ts'

type Status = { management: boolean; synced: boolean }
export interface PrivateServiceOptions {
  /** A borrowed, connected NetBird client in the trusted application. */
  client: {
    allows(ip: string): boolean
    status(): Promise<Status>
    onStatus(listener: (state: Status | null) => void): () => void
    dial(target: {
      host: string
      port: number
      protocol?: 'tcp' | 'udp'
      signal?: AbortSignal
    }): Promise<{
      read(): Promise<Uint8Array | null>
      write(bytes: Uint8Array): Promise<void>
      close(): void
      end(): Promise<void>
    }>
  }
  /** One canonical private IPv4 address. No DNS or exit-node fallback. */
  host: string
  port: number
  expiresAt: number
  allowWrites?: boolean
  signal?: AbortSignal
}

export interface PrivateService {
  fetch(request: Request): Promise<Response>
  close(): void
  closed: Promise<void>
  expiresAt: number
}

// Call done once at EOF, failure, cancellation or revocation.
function held(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  done: () => void,
) {
  const reader = body.getReader()
  const finish = () => {
    signal.removeEventListener('abort', finish)
    done()
  }
  signal.addEventListener('abort', finish, { once: true })
  if (signal.aborted) finish()
  return new ReadableStream<Uint8Array>(
    {
      async pull(out) {
        try {
          const part = await reader.read()
          if (!part.done) return out.enqueue(part.value)
          finish()
          out.close()
        } catch (error) {
          finish()
          out.error(error)
        }
      },
      async cancel(reason) {
        try {
          await reader.cancel(reason)
        } finally {
          finish()
        }
      },
    },
    { highWaterMark: 0 },
  )
}

/** Limit a reviewed application to one explicitly approved private HTTP service. */
export function pairPrivateService(
  options: PrivateServiceOptions,
): PrivateService {
  const { client, host, port, expiresAt, signal } = options
  const writable = options.allowWrites === true
  signal?.throwIfAborted()
  allowedPorts([port])
  if (addressKind(host) !== 'private' || !client.allows(host))
    throw Error('Expected an approved private IPv4 address')
  const lifetime = expiresAt - Date.now()
  if (
    !Number.isSafeInteger(expiresAt) ||
    lifetime <= 0 ||
    lifetime > maxLifetime * 1000
  )
    throw Error('Expected a private grant expiring within one hour')
  const controller = new AbortController()
  const stopped = Promise.withResolvers<void>()
  const flows = socketFlows(
    'Private service',
    (ip, target) =>
      !controller.signal.aborted &&
      Date.now() < expiresAt &&
      ip === host &&
      target === port &&
      client.allows(ip),
    (target) => client.dial(target),
    maxActive,
  )
  // Reuse the peer HTTP flow control. Its synthetic lookup resolves to
  // exactly one operator-selected address without consulting any DNS server.
  const dial = peerConnector(
    {
      connect: flows.connect,
      async lookup() {
        return [host]
      },
    },
    port,
  )
  const timer = setTimeout(close, lifetime)
  let unsubscribe: (() => void) | undefined
  function close() {
    if (controller.signal.aborted) return
    clearTimeout(timer)
    signal?.removeEventListener('abort', close)
    controller.abort()
    flows.close()
    stopped.resolve()
    unsubscribe?.()
  }
  const check = (status: Status | null) => {
    if (!status?.management || !status.synced || !client.allows(host)) close()
  }
  signal?.addEventListener('abort', close, { once: true })
  try {
    unsubscribe = client.onStatus(check)
    if (controller.signal.aborted) unsubscribe()
  } catch (error) {
    close()
    throw error
  }
  const requests = slots(maxActive)
  async function send(request: Request) {
    const { method, path, type } = requestInfo(request, writable)
    const leave = await requests.take(
      AbortSignal.any([controller.signal, request.signal]),
    )
    const abort = AbortSignal.any([
      controller.signal,
      request.signal,
      AbortSignal.timeout(60000),
    ])
    try {
      const body = await bodyBytes(request.body, abort)
      abort.throwIfAborted()
      // The peer is borrowed. Cancelling one application must not stop
      // the peer, but a delayed management query cannot hold the grant.
      const cancelled = Promise.withResolvers<never>()
      const deny = () => cancelled.reject(abort.reason)
      abort.addEventListener('abort', deny, { once: true })
      try {
        check(
          await Promise.race([
            client.status().catch(() => null),
            cancelled.promise,
          ]),
        )
      } finally {
        abort.removeEventListener('abort', deny)
      }
      abort.throwIfAborted()
      const response = await fetchOver(
        dial,
        'http://' + host + ':' + port + path,
        {
          method,
          signal: abort,
          body,
          headers: type ? { 'content-type': type } : {},
        },
      )
      try {
        const meta = reply({
          status: response.status,
          type: response.headers.get('content-type') ?? '',
        })
        // An unread body still occupies one of the peer's connections.
        const body = response.body && held(response.body, abort, leave)
        if (!body) leave()
        return new Response(body, {
          status: meta.status,
          headers: meta.type ? { 'content-type': meta.type } : {},
        })
      } catch (error) {
        void response.body?.cancel().catch(() => {})
        throw error
      }
    } catch (error) {
      leave()
      throw error
    }
  }
  return { fetch: send, close, closed: stopped.promise, expiresAt }
}
