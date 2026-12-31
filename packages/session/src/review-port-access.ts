import type { ReviewGuest } from './review-types.ts'
import type { TemporaryPort } from './environment.ts'
import { localURL } from './review-route.ts'
import { requestService } from './review-http.ts'

export function portAccess(managed: number[]) {
  const active = new Set<number>()
  let sequence = 0
  return async function open(
    guest: ReviewGuest,
    generation: AbortSignal,
    port: number,
    {
      expiresAt,
      signal,
      ...extra
    }: { expiresAt: number; signal?: AbortSignal },
  ): Promise<TemporaryPort> {
    const ttl = expiresAt - Date.now()
    if (
      Object.keys(extra).length ||
      !Number.isSafeInteger(expiresAt) ||
      ttl <= 0 ||
      ttl > 300000 ||
      !Number.isInteger(port) ||
      port < 1024 ||
      port > 65535 ||
      managed.includes(port) ||
      active.has(port) ||
      active.size >= 4
    )
      throw Error('Expected an unmanaged guest port and at most five minutes')
    generation.throwIfAborted()
    signal?.throwIfAborted()
    active.add(port)
    const { port1, port2 } = new MessageChannel()
    const key = ++sequence
    const owner = new AbortController()
    const timer = setTimeout(close, ttl)
    const waiting = Promise.withResolvers<never>()
    function close() {
      if (owner.signal.aborted) return
      clearTimeout(timer)
      active.delete(port)
      signal?.removeEventListener('abort', close)
      generation.removeEventListener('abort', close)
      port2.close()
      void guest.releasePort(key).catch(() => {})
      owner.abort()
      waiting.reject(Error('Temporary guest port closed'))
    }
    function check() {
      if (Date.now() >= expiresAt) close()
      owner.signal.throwIfAborted()
    }
    generation.addEventListener('abort', close, { once: true })
    signal?.addEventListener('abort', close, { once: true })
    try {
      await Promise.race([
        waiting.promise,
        guest.servePort(key, { port, channel: port1, expiresAt }),
      ])
      check()
    } catch (error) {
      port1.close()
      close()
      throw error
    }
    return {
      port,
      expiresAt,
      signal: owner.signal,
      close,
      async fetch(request: Request) {
        check()
        localURL(request)
        if (!['GET', 'HEAD'].includes(request.method))
          throw Error('Temporary views accept GET and HEAD only')
        return requestService(port2, request, owner.signal)
      },
    }
  }
}
