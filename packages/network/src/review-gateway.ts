import {
  bodyBytes,
  hasBody,
  reply,
  requestInfo,
  secret,
} from './connect-wire.ts'

export interface GatewayOptions {
  signal?: AbortSignal
  /** Keep a live response open to revoke on disconnect. Requires a streaming proxy. */
  monitor?: boolean
  /** Optional trusted, same-origin authenticated transport. */
  send?: (url: string, options: RequestInit) => Promise<Response>
}
export interface GatewayOffer {
  readonly id: string
  readonly service: string
  readonly kind: 'netbird' | 'https' | 'internet'
  readonly path: string
  readonly allowWrites: boolean
  readonly ttlSeconds: number
}
export interface GatewayGrant {
  readonly signal: AbortSignal
  readonly allowWrites: boolean
  readonly expiresAt: number
  fetch(request: Request): Promise<Response>
  close(): Promise<void>
}

const offered = new WeakMap<
  GatewayOffer,
  { review: string; revision: string }
>()

function transport(review: string, options: GatewayOptions) {
  if (!/^[a-f0-9]{64}$/.test(review)) throw Error('Expected review ID')
  const send = options.send ?? fetch
  return async (
    operation: string,
    signal: AbortSignal,
    headers: Record<string, string> = {},
    body?: Uint8Array<ArrayBuffer>,
  ) => {
    signal.throwIfAborted()
    return send('/review-gateway/' + operation, {
      method: 'POST',
      credentials: 'same-origin',
      mode: 'same-origin',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      keepalive: operation === 'close',
      headers: { 'x-potty-review': review, ...headers },
      body,
      signal,
    })
  }
}

// Offers contain display information only. Bind approval to the exact response
// and review, so a change of destination cannot inherit an old confirmation.
export async function listGatewayServices(
  review: string,
  options: GatewayOptions = {},
): Promise<GatewayOffer[]> {
  const request = transport(review, options)
  const signal = AbortSignal.timeout(10000)
  const response = await request(
    'list',
    options.signal ? AbortSignal.any([signal, options.signal]) : signal,
  )
  if (!response.ok) throw Error('Review gateway unavailable')
  const list = await response.json()
  if (!Array.isArray(list) || list.length > 128)
    throw Error('Invalid gateway offers')
  return list.map(
    ({ id, service, kind, path, ttlSeconds, allowWrites, revision }) => {
      if (
        !secret(revision) ||
        ![id, service].every(
          (s) => typeof s === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(s),
        ) ||
        !['netbird', 'https', 'internet'].includes(kind) ||
        (kind === 'internet' &&
          (service !== 'egress' ||
            path !== '/https' ||
            allowWrites ||
            ttlSeconds > 180)) ||
        typeof path !== 'string' ||
        !path.startsWith('/') ||
        typeof allowWrites !== 'boolean' ||
        !Number.isInteger(ttlSeconds) ||
        ttlSeconds < 1 ||
        ttlSeconds > 3600
      )
        throw Error('Invalid gateway offer')
      const offer = Object.freeze({
        id,
        service,
        kind,
        path,
        ttlSeconds,
        allowWrites,
      })
      offered.set(offer, { review, revision })
      return offer
    },
  )
}

/** Only call after a trusted reviewer has approved this exact destination. */
export async function openGatewayService(
  review: string,
  offer: GatewayOffer,
  options: GatewayOptions & {
    allowWrites?: boolean
    /** Allow the guest to select public HTTPS sites. Requires monitor: true. */
    allowInternet?: boolean
  } = {},
): Promise<GatewayGrant> {
  const current = offered.get(offer)
  const {
    signal,
    allowWrites = false,
    monitor = false,
    allowInternet = false,
  } = options
  if (
    !current ||
    current.review !== review ||
    typeof allowWrites !== 'boolean' ||
    typeof monitor !== 'boolean' ||
    allowInternet !== (offer.kind === 'internet') ||
    (allowInternet && !monitor) ||
    (allowWrites && !offer.allowWrites)
  )
    throw Error('Select an authorized service from this review')
  offered.delete(offer)
  const send = transport(review, options)
  const controller = new AbortController()
  const deadline = setTimeout(() => controller.abort(), 10000)
  const lifetime = signal
    ? AbortSignal.any([signal, controller.signal])
    : controller.signal
  let opened: Response
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  async function pulse() {
    const chunk = await reader!.read()
    if (chunk.done || chunk.value.length !== 1 || chunk.value[0] !== 1)
      throw Error('Gateway monitoring unavailable')
  }
  try {
    opened = await send('open', lifetime, {
      'x-potty-offer': current.revision,
      'x-potty-writes': allowWrites ? 'yes' : 'no',
      ...(monitor ? { 'x-potty-monitor': 'yes' } : {}),
      ...(allowInternet ? { 'x-potty-internet': 'public-https' } : {}),
    })
    if (monitor && opened.body && opened.status === 200) {
      reader = opened.body.getReader()
      await pulse()
    }
    lifetime.throwIfAborted()
  } catch (error) {
    controller.abort()
    void reader?.cancel().catch(() => {})
    throw error
  } finally {
    clearTimeout(deadline)
  }
  const grant = opened.headers.get('x-potty-grant')
  const expiresAt = Number(opened.headers.get('x-potty-expires'))
  const ttl = expiresAt - Date.now()
  if (
    (monitor ? !reader : opened.status !== 204) ||
    !secret(grant) ||
    !Number.isSafeInteger(expiresAt) ||
    ttl <= 0 ||
    ttl > (allowInternet ? 180000 : 3600000)
  ) {
    controller.abort()
    void reader?.cancel().catch(() => {})
    void opened.body?.cancel().catch(() => {})
    throw Error('Gateway authorization denied')
  }
  const headers = { 'x-potty-grant': grant }
  let closing: Promise<void> | undefined
  const stop = () => void close().catch(() => {})
  const timer = setTimeout(stop, ttl)
  function close(): Promise<void> {
    if (!closing) {
      clearTimeout(timer)
      signal?.removeEventListener('abort', stop)
      closing = Promise.resolve().then(async () => {
        const result = await send('close', AbortSignal.timeout(5000), headers)
        if (result.status !== 204)
          throw Error('Gateway did not confirm revocation')
      })
      controller.abort()
      void reader?.cancel().catch(() => {})
    }
    return closing
  }
  signal?.addEventListener('abort', stop, { once: true })
  if (signal?.aborted) stop()
  signal?.throwIfAborted()
  async function watch() {
    while (!controller.signal.aborted) {
      const timeout = setTimeout(stop, 35000)
      try {
        await pulse()
      } finally {
        clearTimeout(timeout)
      }
    }
  }
  if (reader) void watch().catch(stop)
  return {
    signal: controller.signal,
    allowWrites,
    expiresAt,
    close,
    async fetch(input) {
      if (Date.now() >= expiresAt) stop()
      const lifetime = AbortSignal.any([
        input.signal,
        controller.signal,
        AbortSignal.timeout(60_000),
      ])
      lifetime.throwIfAborted()
      const { path, type, method } = requestInfo(input, allowWrites)
      const body = await bodyBytes(input.body, lifetime)
      const response = await send(
        'call',
        lifetime,
        {
          ...headers,
          'x-potty-path': path,
          'x-potty-method': method,
          'x-potty-type': type,
        },
        body,
      )
      try {
        lifetime.throwIfAborted()
        if ([401, 403, 410].includes(response.status)) stop()
        if (response.status !== 200)
          throw Error('Gateway request denied or failed')
        const result = reply({
          status: Number(response.headers.get('x-potty-status')),
          type: response.headers.get('x-potty-type') ?? '',
        })
        const accepted = hasBody(method, result.status)
        if (!accepted) await response.body?.cancel()
        return new Response(accepted ? response.body : null, {
          status: result.status,
          headers: result.type ? { 'content-type': result.type } : {},
        })
      } catch (error) {
        void response.body?.cancel().catch(() => {})
        throw error
      }
    },
  }
}
