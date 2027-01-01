import { MAX_BODY, IDLE } from './app-limits.ts'

export function requestBody(request: Request) {
  if (request.bodyUsed) throw TypeError('Request body already consumed')
  if (request.body === undefined && !['GET', 'HEAD'].includes(request.method))
    throw TypeError('Use serviceRequest for writes in this browser')
  return request.body ?? null
}

export async function uploadBytes(
  body: ReadableStream<Uint8Array> | null,
  signal: AbortSignal,
) {
  if (!body) return null
  const buffer = new ArrayBuffer(0, { maxByteLength: MAX_BODY })
  const view = new Uint8Array(buffer)
  const reader = body.getReader()
  const abort = () => {
    void reader.cancel().catch(() => {})
  }
  signal.addEventListener('abort', abort, { once: true })
  try {
    signal.throwIfAborted()
    for (;;) {
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      const offset = buffer.byteLength
      if (offset + value.length > MAX_BODY)
        throw Error('Request body exceeds 8 MiB')
      buffer.resize(offset + value.length)
      view.set(value, offset)
    }
    return buffer.transferToFixedLength()
  } catch (e) {
    abort()
    throw e
  } finally {
    signal.removeEventListener('abort', abort)
    reader.releaseLock()
  }
}

export function serviceHeaders(headers: Headers): [string, string][] {
  const blocked =
    /^(?:authorization|proxy-.+|cookie2?|set-cookie2?|host|origin|referer|sec-.+|connection|keep-alive|transfer-encoding|content-length|upgrade|te|trailer)$/i
  return [...headers].filter(([name]) => !blocked.test(name))
}

/** A trusted caller owns one service port. Each response has its own
 * single-credit return path and only reads when the consumer asks. */
export async function requestService(
  port: {
    postMessage(data: Record<string, unknown>, transfer: Transferable[]): void
  },
  request: Request,
  generation: AbortSignal,
): Promise<Response> {
  const url = new URL(request.url)
  if (
    url.origin !== 'http://localhost' ||
    url.pathname.startsWith('//') ||
    url.hash
  )
    throw Error('Expected guest-local URL')
  const signal = AbortSignal.any([generation, request.signal])
  signal.throwIfAborted()
  const body = await uploadBytes(
    requestBody(request),
    AbortSignal.any([signal, AbortSignal.timeout(IDLE)]),
  )
  signal.throwIfAborted()
  const { port1: reply, port2 } = new MessageChannel()
  const result = Promise.withResolvers<Response>()
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined
  let closed = false
  let timer: ReturnType<typeof setTimeout>
  function deadline() {
    clearTimeout(timer)
    timer = setTimeout(() => end(Error('Guest service timed out')), IDLE)
  }
  const abort = () => end(signal.reason)
  // Only end() is successful EOF. An abort reason can be null, false,
  // zero or an empty string, and must still cancel the guest request.
  function end(...failure: [] | [unknown]) {
    if (closed) return
    closed = true
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    if (failure.length) {
      reply.postMessage('cancel')
      result.reject(failure[0])
      stream?.error(failure[0])
    } else stream?.close()
    reply.close()
  }
  reply.onmessage = ({ data }) => {
    if (closed) return
    try {
      deadline()
      if (typeof data?.error === 'string' && data.error) throw Error(data.error)
      if (!stream) {
        // A terminal message before headers cannot provide a response.
        // Response would otherwise silently default to HTTP 200.
        if (!Number.isInteger(data?.status) || !Array.isArray(data.headers))
          throw Error('Malformed service reply')
        const { status, headers } = data
        const options = {
          status,
          headers: serviceHeaders(new Headers(headers)),
        }
        if ([204, 205, 304].includes(status) || request.method === 'HEAD') {
          result.resolve(new Response(null, options))
          reply.postMessage('cancel')
          end()
          return
        }
        const body = new ReadableStream<Uint8Array<ArrayBuffer>>(
          {
            start(controller) {
              stream = controller
            },
            pull() {
              reply.postMessage('pull')
            },
            cancel() {
              stream = undefined
              end(Error('Request cancelled'))
            },
          },
          { highWaterMark: 0 },
        )
        result.resolve(new Response(body, options))
      } else if (data?.done) end()
      else if (data?.chunk instanceof Uint8Array) stream.enqueue(data.chunk)
      else throw Error('Malformed service reply')
    } catch (error) {
      end(error)
    }
  }
  signal.addEventListener('abort', abort, { once: true })
  deadline()
  try {
    port.postMessage(
      {
        method: request.method,
        path: url.pathname + url.search,
        headers: serviceHeaders(request.headers),
        body,
      },
      body ? [port2, body] : [port2],
    )
  } catch (e) {
    end(e)
  }
  return result.promise
}
