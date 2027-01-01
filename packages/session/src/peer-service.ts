import { joinIroh } from './iroh.ts'
import { peerConnector } from '../../network/src/peer-connector.ts'
import { maxActive, maxLifetime } from '../../network/src/connect-wire.ts'
import { IDLE, MAX_WAITING } from './app-limits.ts'
import { monitorGrant, publishResponse, receiveResponse } from './peer-http.ts'

export type ServicePeerOptions = {
  /** Same-origin directory containing the trusted iroh.js and iroh_bg.wasm. */
  assets: string
  /** One configured HTTPS relay origin. No discovery or automatic fallback. */
  relay: string
  expiresAt: number
  signal?: AbortSignal
} & (
  | {
      role: 'publish'
      access: 'observe' | 'interactive'
      serve(request: Request): Promise<Response>
    }
  | {
      role: 'receive'
      /** Select a maximum access level and monitor the live grant. Omit for
       * the original per-request protocol with publisher enforcement only. */
      access?: 'observe' | 'interactive'
    }
)

export interface ServicePeer {
  readonly id: string
  /** Aborted on local revocation or loss of the optional live monitor. */
  readonly signal: AbortSignal
  /** Effective monitored access, available on the receiver after pair(). */
  readonly access?: 'observe' | 'interactive'
  /** Exchange the complete public IDs over a trusted channel before pairing. */
  pair(id: string): Promise<void>
  /** Only the receiver can send requests for http://localhost/. */
  fetch?: (request: Request) => Promise<Response>
  close(): Promise<void>
  readonly closed: Promise<void>
}

// A protocol discriminator in the existing Iroh ALPN. Never dial a host
// or guest port. All application requests go through the selected callback.
const protocol = 49190

export async function openServicePeer(
  options: ServicePeerOptions,
): Promise<ServicePeer> {
  const { role, signal, relay, expiresAt } = options
  signal?.throwIfAborted()
  const lifetime = expiresAt - Date.now()
  if (
    !Number.isSafeInteger(expiresAt) ||
    lifetime <= 0 ||
    lifetime > maxLifetime * 1000
  )
    throw Error('Expected a peer grant expiring within one hour')
  const ceiling = role === 'receive' ? options.access : undefined
  if (ceiling !== undefined && !['observe', 'interactive'].includes(ceiling))
    throw Error('Expected an explicit HTTP access level')
  const publish =
    role === 'publish'
      ? { serve: options.serve, access: options.access }
      : undefined
  if (
    role !== 'receive' &&
    (!publish ||
      !['observe', 'interactive'].includes(publish.access) ||
      typeof publish.serve !== 'function')
  )
    throw Error('Expected an explicit HTTP service grant')
  const assets = new URL(options.assets, location.origin)
  const target = new URL(relay)
  if (
    !globalThis.isSecureContext ||
    assets.origin !== location.origin ||
    assets.username ||
    assets.password ||
    assets.search ||
    assets.hash ||
    !assets.pathname.endsWith('/') ||
    target.origin !== relay ||
    (target.protocol !== 'https:' &&
      !(
        target.protocol === 'http:' &&
        target.hostname === '127.0.0.1' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
      ))
  )
    throw Error(
      'Use trusted same-origin peer assets and one HTTPS relay origin',
    )
  const link = await joinIroh(assets.href, {
    mode: publish ? 'publish' : 'dial',
    port: protocol,
    relay,
  })
  if (signal?.aborted || Date.now() >= expiresAt) {
    await link.close()
    throw Error('Peer grant ended during startup')
  }
  const dial = peerConnector(link.backend, protocol)
  const calls = new Set<AbortController>()
  const waiting = new Set<() => void>()
  const stopped = Promise.withResolvers<void>()
  const life = new AbortController()
  let monitoring = false
  let access: 'observe' | 'interactive' | undefined
  const capacity = () => maxActive + Number(monitoring)
  let paired = false
  let revoked = false
  const timer = setTimeout(close, expiresAt - Date.now())
  function close() {
    if (!revoked) {
      revoked = true
      paired = false
      clearTimeout(timer)
      signal?.removeEventListener('abort', close)
      access = undefined
      for (const next of [...waiting]) next()
      for (const controller of calls) controller.abort()
      life.abort()
      void link.close().then(stopped.resolve, stopped.reject)
    }
    return stopped.promise
  }
  signal?.addEventListener('abort', close, { once: true })
  function begin() {
    if (revoked || !paired || Date.now() >= expiresAt)
      throw Error('No active peer grant')
    if (calls.size >= capacity()) throw Error('Peer request limit reached')
    const controller = new AbortController()
    calls.add(controller)
    let idle: ReturnType<typeof setTimeout>
    const refresh = () => {
      if (controller.signal.aborted) return
      if (Date.now() >= expiresAt) return controller.abort()
      clearTimeout(idle)
      idle = setTimeout(() => controller.abort(), IDLE)
    }
    controller.signal.addEventListener(
      'abort',
      () => {
        clearTimeout(idle)
        calls.delete(controller)
        waiting.values().next().value?.()
      },
      { once: true },
    )
    refresh()
    return { controller, refresh }
  }
  // One page can load more files at once than the publisher accepts. Hand
  // each freed slot to the oldest request instead of failing the others.
  // Live streams can keep every slot, so a request only waits for so long.
  function turn(signal: AbortSignal, wait = IDLE) {
    if (calls.size < capacity()) return begin()
    if (waiting.size >= MAX_WAITING) throw Error('Peer request limit reached')
    const ready = Promise.withResolvers<ReturnType<typeof begin>>()
    const timer = setTimeout(() => {
      leave()
      ready.reject(Error('Peer request timed out waiting for a slot'))
    }, wait)
    function leave() {
      clearTimeout(timer)
      waiting.delete(next)
      signal.removeEventListener('abort', abort)
    }
    function next() {
      leave()
      try {
        ready.resolve(begin())
      } catch (error) {
        ready.reject(error)
      }
    }
    function abort() {
      leave()
      ready.reject(signal.reason)
    }
    waiting.add(next)
    signal.addEventListener('abort', abort, { once: true })
    return ready.promise
  }
  function monitor(controller: AbortController) {
    controller.signal.throwIfAborted()
    if (monitoring) throw Error('Peer already monitored')
    monitoring = true
    controller.signal.addEventListener('abort', close, { once: true })
  }
  async function listen() {
    const server = await link.listen(protocol)
    while (!revoked) {
      const socket = await server.accept()
      let call: ReturnType<typeof begin>
      try {
        // A cancelled request frees its slot at the receiver first. The next
        // one can arrive before the cancellation does, so allow it a moment.
        const slot = turn(life.signal, 2000)
        call = slot instanceof Promise ? await slot : slot
      } catch {
        socket.close()
        continue
      }
      const { controller, refresh } = call
      controller.signal.addEventListener('abort', () => socket.close(), {
        once: true,
      })
      void socket
        .connected()
        .then(() =>
          publishResponse(
            {
              async read() {
                const bytes = await socket.read()
                refresh()
                return bytes
              },
              async write(bytes) {
                await socket.write(bytes)
                refresh()
              },
              end: () => socket.end(),
            },
            controller,
            publish!.access,
            publish!.serve,
            () => monitor(controller),
          ),
        )
        .catch(() => {})
        .finally(() => controller.abort())
    }
  }
  async function stream(signal: AbortSignal, refresh: () => void) {
    const socket = await dial(protocol, { signal })
    const reader = socket.readable.getReader()
    const writer = socket.writable.getWriter()
    const cancel = () => {
      void reader.cancel().catch(() => {})
      void writer.abort().catch(() => {})
    }
    if (signal.aborted) cancel()
    signal.throwIfAborted()
    signal.addEventListener('abort', cancel, { once: true })
    return {
      async read() {
        const part = await reader.read()
        refresh()
        return part.value ?? null
      },
      async write(bytes: Uint8Array) {
        await writer.write(bytes)
        refresh()
      },
    }
  }
  async function fetch(request: Request) {
    if (ceiling && !access) throw Error('No active peer grant')
    request.signal.throwIfAborted()
    const { controller, refresh } = await turn(request.signal)
    const stop = () => controller.abort()
    const signal = controller.signal
    request.signal.addEventListener('abort', stop, { once: true })
    signal.addEventListener(
      'abort',
      () => request.signal.removeEventListener('abort', stop),
      { once: true },
    )
    try {
      request.signal.throwIfAborted()
      if (access === 'observe' && !['GET', 'HEAD'].includes(request.method)) {
        stop()
        return new Response('Writes disabled for this live preview.', {
          status: 403,
        })
      }
      return await receiveResponse(
        request,
        () => stream(signal, refresh),
        signal,
        stop,
      )
    } catch (error) {
      stop()
      throw error
    }
  }
  return {
    id: link.id,
    signal: life.signal,
    get access() {
      return access
    },
    async pair(id: string) {
      if (paired || revoked || Date.now() >= expiresAt)
        throw Error('Peer grant unavailable')
      link.pair(id)
      paired = true
      if (publish)
        void listen().catch(() => {
          void close()
        })
      else if (ceiling) {
        try {
          const { controller, refresh } = begin()
          monitor(controller)
          const channel = await stream(controller.signal, refresh)
          const grant = await monitorGrant(channel, ceiling, controller.signal)
          void grant.closed.catch(() => controller.abort())
          controller.signal.throwIfAborted()
          access = grant.access
        } catch (error) {
          void close()
          throw error
        }
      }
    },
    fetch: publish ? undefined : fetch,
    close,
    closed: stopped.promise,
  }
}
