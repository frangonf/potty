import {
  chunkSize,
  hasBody,
  idle,
  invitation,
  maxActive,
  bodyBytes,
  requestInfo,
  requestHeaders,
  query,
  reply,
  secret,
  type Query,
  type Reply,
} from './connect-wire.ts'
import { pairedSocket } from './connect-ws.ts'

export interface PairingInfo {
  mode: 'connect' | 'share'
  /** The trusted Potty page. This is never the untrusted app origin. */
  origin: string
  /** Native frontend listener (connect) or fixed loopback backend (share). */
  port: number
  clientOrigin?: string
  /** Separate explicit consent required. Always writable. */
  wsPath?: string
  allowWrites: boolean
  expiresAt: number
}

export interface PairingOptions {
  /** Required for connect only. The caller selects exactly one guest service. */
  serve?: (request: Request) => Promise<Response>
  /** Bind the exact approved path on the same direct, non-development guest service. */
  webSocket?: {
    path: string
    open(channel: MessagePort, signal: AbortSignal): Promise<void>
  }
  /** Abort on guest reset, replacement, revocation or disposal. */
  signal?: AbortSignal
}

export interface ServiceConnection {
  mode: 'connect' | 'share'
  expiresAt: number
  /** Only share provides a fetch function. Use the synthetic origin http://localhost. */
  fetch?: (request: Request) => Promise<Response>
  closed: Promise<void>
  close(): void
}

/** Decode the CLI's request without connecting. Display it before seeking consent. */
export function inspectPairing(code: string): PairingInfo {
  const { mode, origin, port, clientOrigin, allowWrites, expiresAt, wsPath } =
    invitation(code)
  return {
    mode,
    origin,
    port,
    clientOrigin,
    allowWrites,
    expiresAt,
    ...(wsPath ? { wsPath } : {}),
  }
}

// A long-lived control response ties the CLI grant to this page. The body
// contains the handshake, request metadata, cancellations and any single
// authorized WebSocket message awaiting guest acknowledgement.
async function* notices(body: ReadableStream<Uint8Array>, limit: number) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  try {
    for (;;) {
      const part = await reader.read()
      if (part.done) return
      pending += decoder.decode(part.value, { stream: true })
      let i
      while ((i = pending.indexOf('\n')) >= 0) {
        if (i > limit) throw Error('Invalid pairing frame')
        const line = pending.slice(0, i)
        pending = pending.slice(i + 1)
        if (line) yield JSON.parse(line)
      }
      if (pending.length > limit) throw Error('Invalid pairing frame')
    }
  } finally {
    void reader.cancel().catch(() => {})
  }
}

/** Pair once from a trusted host page. No CLI secret reaches a guest or app. */
export async function pairService(
  code: string,
  options: PairingOptions = {},
): Promise<ServiceConnection> {
  const { mode, expiresAt, origin, ticket, controlPort, allowWrites, wsPath } =
    invitation(code)
  const { signal, serve, webSocket } = options
  signal?.throwIfAborted()
  if (globalThis.location && globalThis.location.origin !== origin)
    throw Error('This invitation is for another Potty origin')
  if (mode === 'connect' ? typeof serve !== 'function' : serve !== undefined)
    throw Error('Select one guest service for connect only')
  if (
    wsPath
      ? !signal ||
        webSocket?.path !== wsPath ||
        typeof webSocket.open !== 'function'
      : webSocket !== undefined
  )
    throw Error(
      'Approve the exact writable WebSocket path and its service lifetime',
    )
  const base =
    'http://127.0.0.1:' + controlPort + (wsPath ? '/potty/2/' : '/potty/1/')
  const lifetime = new AbortController()
  const socket =
    webSocket &&
    pairedSocket(webSocket.open.bind(webSocket), send, lifetime.signal)
  const stopped = Promise.withResolvers<void>()
  const running = new Map<number, AbortController>()
  const expiry = setTimeout(close, Math.max(0, expiresAt - Date.now()))
  signal?.addEventListener('abort', close, { once: true })
  function close() {
    if (lifetime.signal.aborted) return
    clearTimeout(expiry)
    signal?.removeEventListener('abort', close)
    lifetime.abort()
    for (const task of running.values()) task.abort()
    running.clear()
    stopped.resolve()
  }
  let token = ticket
  async function send(
    path: string,
    abort: AbortSignal,
    body?: Uint8Array<ArrayBuffer>,
    meta?: Query | Reply,
  ) {
    abort.throwIfAborted()
    const headers = new Headers({ Authorization: 'Bearer ' + token })
    if (meta)
      headers.set('X-Potty-HTTP', encodeURIComponent(JSON.stringify(meta)))
    const response = await fetch(base + path, {
      method: 'POST',
      headers,
      body,
      signal: abort,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    })
    if (!response.ok) {
      void response.body?.cancel()
      throw Error('Local service refused the request')
    }
    return response
  }
  let localRequests = 0
  async function local(request: Request) {
    const deadline = new AbortController()
    const abort = AbortSignal.any([
      lifetime.signal,
      request.signal,
      deadline.signal,
    ])
    abort.throwIfAborted()
    const metadata = requestInfo(request, allowWrites)
    if (localRequests >= maxActive)
      throw Error('Too many local service requests')
    localRequests++
    // Keep ownership through EOF/cancel, including a response already queued
    // by fetch. A revoked grant must not expose buffered data to a later read.
    let active = true
    let reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>> | undefined
    let output:
      ReadableStreamDefaultController<Uint8Array<ArrayBuffer>> | undefined
    let buffer: Uint8Array<ArrayBuffer> | undefined
    let timer: ReturnType<typeof setTimeout>
    const revoke = () => {
      release()
      output?.error(abort.reason)
    }
    function arm() {
      clearTimeout(timer)
      timer = setTimeout(
        () => deadline.abort(Error('Local service timed out')),
        idle,
      )
    }
    function release() {
      if (!active) return
      active = false
      clearTimeout(timer)
      buffer = undefined
      abort.removeEventListener('abort', revoke)
      void reader?.cancel().catch(() => {})
      localRequests--
    }
    arm()
    try {
      const result = await send(
        'local',
        abort,
        await bodyBytes(request.body, abort),
        metadata,
      )
      reader = result.body?.getReader()
      abort.throwIfAborted()
      const { status, type } = reply(
        JSON.parse(
          decodeURIComponent(result.headers.get('X-Potty-HTTP') ?? ''),
        ),
      )
      const init = {
        status,
        headers: type ? { 'content-type': type } : undefined,
      }
      if (!hasBody(metadata.method, status) || !reader) {
        release()
        return new Response(null, init)
      }
      const source = reader
      arm()
      abort.addEventListener('abort', revoke, { once: true })
      const stream = new ReadableStream<Uint8Array<ArrayBuffer>>(
        {
          start(controller) {
            output = controller
          },
          async pull(controller) {
            try {
              if (!buffer?.length) {
                const next = await source.read()
                if (!active) return
                if (next.done) {
                  release()
                  controller.close()
                  return
                }
                buffer = next.value
              }
              arm()
              controller.enqueue(buffer.slice(0, chunkSize))
              buffer =
                buffer.length > chunkSize
                  ? buffer.subarray(chunkSize)
                  : undefined
            } catch (error) {
              if (active) {
                release()
                controller.error(error)
              }
            }
          },
          cancel: release,
        },
        { highWaterMark: 0 },
      )
      return new Response(stream, init)
    } catch (error) {
      release()
      throw error
    }
  }
  async function forward(id: number, message: Query, abort: AbortSignal) {
    const selected = query(message, allowWrites)
    const { method, path } = selected
    const prefix = id + '/'
    const body =
      method === 'GET' || method === 'HEAD'
        ? undefined
        : await bodyBytes((await send(prefix + 'upload', abort)).body, abort)
    abort.throwIfAborted()
    const input = new Request('http://localhost' + path, {
      method,
      headers: requestHeaders(selected),
      body,
      signal: abort,
      credentials: 'omit',
      redirect: 'error',
    })
    // Firefox has no Request.body. Expose the known bytes to guest services.
    if (body && input.body === undefined)
      Object.defineProperty(input, 'body', { value: new Response(body).body })
    const response = await serve!(input)
    const reader = response.body?.getReader()
    const cancel = () => void reader?.cancel().catch(() => {})
    abort.addEventListener('abort', cancel, { once: true })
    try {
      const meta = reply({
        status: response.status,
        type: response.headers.get('content-type') ?? '',
      })
      await send(prefix + 'reply', abort, undefined, meta)
      if (reader && hasBody(method, meta.status)) {
        for (;;) {
          const part = await reader.read()
          if (part.done) break
          // The CLI acknowledges each bounded write only after the local
          // frontend drains. No retry after an uncertain delivery.
          for (let i = 0; i < part.value.length; i += chunkSize)
            await send(
              prefix + 'data',
              abort,
              part.value.slice(i, i + chunkSize),
            )
        }
      }
      await send(prefix + 'end', abort)
    } finally {
      abort.removeEventListener('abort', cancel)
      cancel()
    }
  }
  async function listen(events: ReturnType<typeof notices>) {
    try {
      for await (const event of events) {
        if (lifetime.signal.aborted) break
        const { id, cancel, done, request } = event
        if (!serve || !Number.isSafeInteger(id) || id < 1) break
        if (event.ws !== undefined) {
          if (!socket) break
          socket(event)
          continue
        }
        if (cancel || done) {
          if (cancel) running.get(id)?.abort()
          running.delete(id)
          continue
        }
        if (running.has(id) || running.size >= maxActive) break
        const task = new AbortController()
        running.set(id, task)
        void forward(id, request, task.signal)
          .catch(async () => {
            if (!task.signal.aborted)
              await send(id + '/error', task.signal).catch(close)
          })
          .finally(() => running.delete(id))
      }
    } finally {
      close()
    }
  }
  const opening = setTimeout(close, 10000)
  try {
    const response = await send('pair', lifetime.signal)
    const events = notices(response.body!, socket ? 2 * chunkSize : 8192)
    const { value, done } = await events.next()
    // Only the ticket went over the wire. The returned full invitation
    // must also match its private proof and the reviewed service details.
    if (done || value.code !== code || !secret(value.token))
      throw Error('Wrong local service')
    lifetime.signal.throwIfAborted()
    token = value.token
    void listen(events).catch(close)
    return {
      mode,
      expiresAt,
      fetch: mode === 'share' ? local : undefined,
      close,
      closed: stopped.promise,
    }
  } catch (error) {
    close()
    throw error
  } finally {
    clearTimeout(opening)
  }
}
