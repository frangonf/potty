// The same checks run at both ends. In particular a browser message cannot
// select the origin, port or credentials used for an upstream request.
export const maxUpload = 8 * 1024 * 1024
export const chunkSize = 64 * 1024
export const maxActive = 4
export const maxLifetime = 3600
export const idle = 60000

/** Hand each freed slot to the oldest waiter. A page can load more at once
 * than a grant accepts, and live streams can keep every slot, so both the
 * queue and the time spent in it are bounded. */
export function slots(limit: number, maxWaiting = 256) {
  let active = 0
  const waiting = new Set<() => void>()
  function hold() {
    let held = true
    return () => {
      if (!held) return
      held = false
      const next = waiting.values().next().value
      if (next) next()
      else active--
    }
  }
  return {
    get full() {
      return active >= limit
    },
    /** Resolves to the function that releases the slot. */
    async take(signal: AbortSignal, wait = idle): Promise<() => void> {
      signal.throwIfAborted()
      if (active < limit) {
        active++
        return hold()
      }
      if (waiting.size >= maxWaiting) throw Error('Too many waiting requests')
      const ready = Promise.withResolvers<() => void>()
      const leave = () => {
        clearTimeout(timer)
        waiting.delete(next)
        signal.removeEventListener('abort', abort)
      }
      const next = () => {
        leave()
        ready.resolve(hold())
      }
      const abort = () => {
        leave()
        ready.reject(signal.reason)
      }
      const timer = setTimeout(() => {
        leave()
        ready.reject(Error('Request timed out waiting for a slot'))
      }, wait)
      waiting.add(next)
      signal.addEventListener('abort', abort, { once: true })
      return ready.promise
    },
  }
}

export type Invitation = {
  mode: 'connect' | 'share'
  port: number
  origin: string
  clientOrigin?: string
  wsPath?: string
  allowWrites: boolean
  expiresAt: number
  controlPort: number
  ticket: string
  proof: string
}

export function portNumber(value: number, dynamic = false): number {
  if (dynamic && value === 0) return 0
  if (!Number.isInteger(value) || value < 1024 || value > 65535)
    throw Error('Expected a port from 1024 through 65535')
  return value
}

export function trustedOrigin(value: string, localOnly = false): string {
  const url = typeof value === 'string' && URL.parse(value)
  if (
    !url ||
    url.origin !== value ||
    value.length > 512 ||
    !['https:', 'http:'].includes(url.protocol) ||
    ((localOnly || url.protocol === 'http:') &&
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
  )
    throw Error(
      localOnly
        ? 'Expected an exact loopback frontend origin'
        : 'Expected an exact HTTPS or loopback Potty origin',
    )
  return value
}

export function secret(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(value)
}

export function socketPath(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > 256 ||
    !value.startsWith('/api/') ||
    !value
      .slice(5)
      .split('/')
      .every((part) => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part))
  )
    throw Error('Expected one exact WebSocket path below /api/')
  return value
}

/** Validate an upgrade before opening another channel. Never forward a header map. */
export function socketRequest(
  request: {
    method?: string
    url?: string
    headers: Record<string, string | string[] | undefined>
  },
  host: string,
  origin: string,
  path: string,
) {
  const { headers } = request
  const key = headers['sec-websocket-key']
  return request.method === 'GET' &&
    request.url === path &&
    headers.host === host &&
    headers.origin === origin &&
    (headers['sec-fetch-site'] === undefined ||
      headers['sec-fetch-site'] === 'same-origin') &&
    headers.upgrade?.toString().toLowerCase() === 'websocket' &&
    headers['sec-websocket-version'] === '13' &&
    headers['sec-websocket-protocol'] === undefined &&
    headers['content-length'] === undefined &&
    headers['transfer-encoding'] === undefined &&
    typeof key === 'string' &&
    /^[a-zA-Z0-9+/]{22}==$/.test(key)
    ? key
    : undefined
}

export function invitation(code: string): Invitation {
  if (
    typeof code !== 'string' ||
    !/^potty[12]\.[a-zA-Z0-9_-]{1,2048}$/.test(code)
  )
    throw Error('Invalid pairing code')
  const meta: Invitation = JSON.parse(
    atob(code.slice(7).replaceAll('-', '+').replaceAll('_', '/')),
  )
  portNumber(meta.controlPort)
  portNumber(meta.port)
  trustedOrigin(meta.origin)
  if (meta.mode === 'connect') trustedOrigin(meta.clientOrigin!, true)
  // Only a new invitation version can request a writable WebSocket grant.
  if (code.startsWith('potty2.')) {
    socketPath(meta.wsPath)
    if (meta.mode !== 'connect' || meta.allowWrites !== true)
      throw Error('Only connect supports writable WebSockets')
  } else if (meta.wsPath !== undefined)
    throw Error('Invalid WebSocket invitation')
  if (
    !secret(meta.ticket) ||
    !secret(meta.proof) ||
    (meta.mode !== 'share' && meta.mode !== 'connect') ||
    typeof meta.allowWrites !== 'boolean' ||
    !Number.isSafeInteger(meta.expiresAt) ||
    meta.expiresAt <= Date.now() ||
    meta.expiresAt > Date.now() + maxLifetime * 1000
  )
    throw Error('Invalid or expired pairing code')
  return meta
}

function contentType(value: unknown): string {
  if (typeof value !== 'string' || !/^[\x20-\x7e]{0,256}$/.test(value))
    throw Error('Invalid HTTP content type')
  return value
}

// Additive potty1 metadata. Old clients can still exchange ordinary requests.
const eventType = 'text/event-stream'
export type Query = {
  path: string
  method: string
  type: string
  accept?: typeof eventType
  lastEventId?: string
}

export function eventHeaders(
  method: string | undefined,
  accept?: string | null,
  lastEventId?: string | string[] | null,
): Pick<Query, 'accept' | 'lastEventId'> {
  if (method !== 'GET' || accept?.trim().toLowerCase() !== eventType) return {}
  if (Array.isArray(lastEventId)) throw Error('Expected one event ID')
  return {
    accept: eventType,
    ...(lastEventId ? { lastEventId } : {}),
  }
}

/** Reconstruct only fields validated by query. Never copy a header map. */
export function requestHeaders({
  type,
  accept,
  lastEventId,
}: Query): Record<string, string> {
  return {
    ...(type ? { 'content-type': type } : {}),
    ...(accept ? { accept } : {}),
    ...(lastEventId ? { 'last-event-id': lastEventId } : {}),
  }
}

export function query(value: Query, allowWrites: boolean): Query {
  const { path, method, type, accept, lastEventId } = value
  if (
    typeof path !== 'string' ||
    !/^\/[!-~]{0,2047}$/.test(path) ||
    path.startsWith('//') ||
    path.includes('\\') ||
    path.includes('#') ||
    typeof method !== 'string' ||
    (!['GET', 'HEAD'].includes(method) &&
      !(allowWrites && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)))
  )
    throw Error('Unsupported request path or method')
  if (
    (accept !== undefined && (method !== 'GET' || accept !== eventType)) ||
    (lastEventId !== undefined &&
      (!accept ||
        typeof lastEventId !== 'string' ||
        !/^[\x20-\x7e]{1,256}$/.test(lastEventId)))
  )
    throw Error('Invalid event stream metadata')
  return {
    path,
    method,
    type: contentType(type),
    ...eventHeaders(method, accept, lastEventId),
  }
}

export type Reply = { status: number; type: string }
export function reply({ status, type }: Reply): Reply {
  // Neither side follows or exposes redirects to a new destination.
  if (
    !Number.isInteger(status) ||
    status < 200 ||
    status > 599 ||
    (status >= 300 && status < 400)
  )
    throw Error('Unsupported response status')
  return { status, type: contentType(type) }
}

export function hasBody(method: string, status: number): boolean {
  return method !== 'HEAD' && status !== 204 && status !== 205
}

export async function bodyBytes(
  body: ReadableStream<Uint8Array> | null,
  signal: AbortSignal,
) {
  if (!body) return
  const reader = body.getReader()
  const cancel = () => void reader.cancel().catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  let bytes = new Uint8Array(0)
  let total = 0
  try {
    for (;;) {
      signal.throwIfAborted()
      const part = await reader.read()
      signal.throwIfAborted()
      if (part.done) break
      const end = total + part.value.byteLength
      if (end > maxUpload) throw Error('Upload exceeds 8 MiB')
      if (end > bytes.byteLength) {
        const larger = new Uint8Array(
          Math.min(maxUpload, Math.max(end, total * 2)),
        )
        larger.set(bytes)
        bytes = larger
      }
      bytes.set(part.value, total)
      total = end
    }
    return bytes.subarray(0, total)
  } catch (error) {
    cancel()
    throw error
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

export function requestInfo(request: Request, allowWrites: boolean): Query {
  // Some browsers expose no request stream. Never send an empty write.
  if (
    request.bodyUsed ||
    (request.body === undefined && !['GET', 'HEAD'].includes(request.method))
  )
    throw TypeError('Request body unavailable. Use serviceRequest for writes')
  const url = new URL(request.url)
  if (
    url.origin !== 'http://localhost' ||
    url.username ||
    url.password ||
    url.hash
  )
    throw Error('Expected a request for http://localhost')
  return query(
    {
      path: url.pathname + url.search,
      method: request.method,
      type: request.headers.get('content-type') ?? '',
      ...eventHeaders(
        request.method,
        request.headers.get('accept'),
        request.headers.get('last-event-id'),
      ),
    },
    allowWrites,
  )
}
