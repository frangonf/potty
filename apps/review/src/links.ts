import type { Run } from './reviews.ts'
import type { ServiceFetcher } from '@potty/session/environment'

type Activity = {
  readonly requestCount?: number
  readonly requestedHosts?: readonly string[]
}
export type Connection = {
  run: Run
  identity: string
  label: string
  direction: 'publish' | 'replace' | 'guest'
  service: string
  allowWrites: boolean
  expiresAt: number
  signal: AbortSignal
  close(): void
  readonly calls: number
  readonly requestedHosts?: readonly string[]
  recordRequest(): void
  count: (handler: ServiceFetcher) => ServiceFetcher
  bind(
    owner: Activity & {
      close: () => void | Promise<void>
      signal?: AbortSignal
      closed?: Promise<void>
    },
  ): void
}

export function connection(
  run: Run,
  details: Pick<
    Connection,
    'label' | 'service' | 'direction' | 'allowWrites' | 'expiresAt'
  >,
  warn: (text: string) => void,
): Connection {
  const life = new AbortController()
  const generation = run.env.signal
  const remaining = details.expiresAt - Date.now()
  if (
    !Number.isSafeInteger(details.expiresAt) ||
    remaining <= 0 ||
    remaining > 3600000
  )
    throw Error('This approval has expired or exceeds one hour.')
  generation.throwIfAborted()
  const timer = setTimeout(close, remaining)
  const cleanups: (() => void)[] = []
  generation.addEventListener('abort', close, { once: true })
  function close() {
    if (life.signal.aborted) return
    generation.removeEventListener('abort', close)
    clearTimeout(timer)
    life.abort()
    for (const release of cleanups.splice(0).reverse()) release()
  }
  let observed: Activity | undefined
  let calls = 0
  const link: Connection = {
    ...details,
    identity: crypto.randomUUID(),
    run,
    signal: life.signal,
    get requestedHosts() {
      return observed?.requestedHosts
    },
    get calls() {
      return observed?.requestCount ?? calls
    },
    recordRequest() {
      if (Date.now() >= details.expiresAt) close()
      life.signal.throwIfAborted()
      calls++
    },
    count: (handler) => async (request) => {
      link.recordRequest()
      return handler(request)
    },
    bind(owner) {
      function failure() {
        warn('Local access ended. The remote service did not confirm shutdown.')
      }
      function cleanup() {
        owner.signal?.removeEventListener('abort', close)
        try {
          void Promise.resolve(owner.close()).catch(failure)
        } catch {
          failure()
        }
      }
      if (life.signal.aborted) cleanup()
      life.signal.throwIfAborted()
      cleanups.push(cleanup)
      if (owner.requestCount !== undefined) observed = owner
      owner.signal?.addEventListener('abort', close, { once: true })
      if (owner.closed) void owner.closed.then(close, close)
      if (owner.signal?.aborted) close()
      life.signal.throwIfAborted()
    },
    close,
  }
  return link
}
export function attach(link: Connection, fetch: ServiceFetcher) {
  const { signal, service, allowWrites, expiresAt, run } = link
  link.bind(
    run.env.connect(service, link.count(fetch), {
      signal,
      allowWrites,
      expiresAt,
    }),
  )
}
