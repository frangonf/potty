// Some browsers expose Response.body but no Request.body. Transfer only
// bounded uploads to the controlling service worker before issuing a write.
// The request carries an opaque, one-use handle. The body and path never go
// into the handle. The normal display authorization still applies.
import { MAX_ACTIVE, MAX_BODY, BODY_BUDGET } from './app-limits.ts'
import { missingRequestStream, uploadBlob } from './preview-upload-request.ts'

export const ticketHeader = 'x-potty-upload-id'
const lifetime = 5000
const perClient = BODY_BUDGET / MAX_BODY
const unsupported = 'Use same-origin fetch(url, {method, body}) in this browser'

export async function binding(request: Request) {
  if (request.url.length > 8192 || request.method.length > 64)
    throw TypeError(unsupported)
  const url = new URL(request.url)
  url.hash = ''
  const key = new TextEncoder().encode(request.method + '\n' + url.href)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', key))
  return btoa(String.fromCharCode(...digest))
}

export function installUploads() {
  if (!missingRequestStream) return
  const controller = navigator.serviceWorker?.controller
  if (!controller) return
  const send = window.fetch.bind(window)
  let active = 0
  window.fetch = async (input, init = {}) => {
    const method = String(
      init.method ?? (input instanceof Request ? input.method : 'GET'),
    ).toUpperCase()
    if (method === 'GET' || method === 'HEAD') return send(input, init)
    if (
      !(typeof input === 'string' || input instanceof URL) ||
      init.mode === 'no-cors'
    )
      throw TypeError(unsupported)
    const request = new Request(input, {
      ...init,
      body: null,
      redirect: 'error',
    })
    const url = new URL(request.url)
    if (
      url.origin !== location.origin ||
      url.pathname.startsWith('/__potty/') ||
      request.headers.has(ticketHeader)
    )
      throw TypeError(unsupported)
    if (active >= perClient) throw TypeError('Too many concurrent uploads')
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(lifetime),
    ])
    signal.throwIfAborted()
    const { port1, port2 } = new MessageChannel()
    const reply = Promise.withResolvers<string>()
    const cancel = () => reply.reject(signal.reason)
    active++
    try {
      const body = uploadBlob(init.body)
      const ticket = await binding(request)
      signal.throwIfAborted()
      if (body?.type && !request.headers.has('content-type'))
        request.headers.set('content-type', body.type)
      port1.onmessage = ({ data }) =>
        typeof data === 'string'
          ? reply.resolve(data)
          : reply.reject(TypeError('Upload rejected'))
      controller.postMessage({ type: 'offer', ticket, body }, [port2])
      signal.addEventListener('abort', cancel, { once: true })
      request.headers.set(ticketHeader, await reply.promise)
      signal.throwIfAborted()
      return await send(request)
    } finally {
      active--
      signal.removeEventListener('abort', cancel)
      port1.postMessage('discard')
      port1.close()
    }
  }
}

type Upload = {
  ticket: string
  client: string
  body: Blob | null
  expires: number
  close: () => void
}
export function uploadQueue(now = Date.now) {
  const pending = new Map<string, Upload>()
  let total = 0
  return {
    offer(client: string, value: unknown, port: MessagePort) {
      const { ticket, body } = (value ?? {}) as Upload
      if (
        !client ||
        typeof ticket !== 'string' ||
        ticket.length !== 44 ||
        (body !== null && (!(body instanceof Blob) || body.size > MAX_BODY)) ||
        total + (body?.size ?? 0) > BODY_BUDGET ||
        pending.size >= MAX_ACTIVE ||
        [...pending.values()].filter((item) => item.client === client).length >=
          perClient
      ) {
        port.postMessage(null)
        port.close()
        return Promise.resolve()
      }
      const token = crypto.randomUUID()
      const done = Promise.withResolvers<void>()
      function close() {
        if (!pending.delete(token)) return
        total -= body?.size ?? 0
        clearTimeout(timer)
        port.close()
        done.resolve()
      }
      const timer = setTimeout(close, lifetime)
      pending.set(token, {
        client,
        ticket,
        body,
        expires: now() + lifetime,
        close,
      })
      total += body?.size ?? 0
      port.onmessage = close
      port.postMessage(token)
      return done.promise
    },
    clear(client?: string) {
      for (const item of pending.values())
        if (client === undefined || item.client === client) item.close()
    },
    async take(request: Request, client: string) {
      const token = request.headers.get(ticketHeader)
      if (!token && ['GET', 'HEAD'].includes(request.method)) return null
      if (!token || token.length !== 36) throw TypeError(unsupported)
      const item = pending.get(token)
      if (!item || item.client !== client) throw TypeError(unsupported)
      // Re-check after the async digest. Teardown or another fetch may
      // already have consumed this handle in the meantime.
      try {
        const ticket = await binding(request)
        if (
          !pending.has(token) ||
          item.expires <= now() ||
          item.ticket !== ticket
        )
          throw TypeError(unsupported)
        return item.body
      } finally {
        item.close()
      }
    },
  }
}
