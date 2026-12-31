// Runs on the preview origin. Static files come from that origin's host.
// Backend paths go to the preview shell, which holds the port to the guest.
import {
  isBackend,
  previewHeaders,
  RESERVED,
  PREVIEW_LOCK,
} from './branch-http.ts'
import {
  BODY_BUDGET,
  IDLE,
  MAX_BODY,
  MAX_ACTIVE,
  MAX_WAITING,
} from '../../../packages/session/src/app-limits.ts'

declare const BRANCH: { port: number; backend: string[] }
type Client = {
  id: string
  url: string
  postMessage(value: unknown, transfer: Transferable[]): void
}
type Worker = {
  addEventListener(
    type: 'install' | 'activate' | 'fetch' | 'message',
    listener: (event: {
      data: unknown
      source?: Client
      ports: readonly MessagePort[]
      clientId: string
      request: Request
      waitUntil(work: Promise<unknown>): void
      respondWith(response: Promise<Response>): void
    }) => void,
  ): void
  skipWaiting(): Promise<void>
  clients: {
    claim(): Promise<void>
    get(id: string): Promise<Client | undefined>
  }
}
type Reply =
  | { status: number; headers: [string, string][] }
  | { chunk: Uint8Array<ArrayBuffer> }
  | { done: true }
  | { error: string }

const worker = self as unknown as Worker

worker.addEventListener('install', () => void worker.skipWaiting())
worker.addEventListener('activate', (event) =>
  event.waitUntil(worker.clients.claim()),
)
worker.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (
    url.origin !== location.origin ||
    !isBackend(url.pathname, BRANCH.backend)
  )
    return
  // Keep this worker running until the last body chunk has been delivered.
  const finished = Promise.withResolvers<void>()
  event.waitUntil(finished.promise)
  event.respondWith(ask(event.request, url, event.clientId, finished.resolve))
})

// The shell reports a stopped guest. Its open replies cannot arrive any more.
const open = new Map<() => void, string>()
let buffered = 0
worker.addEventListener('message', ({ data, source, ports }) => {
  if (data === 'identify' && source && ports[0]) {
    ports[0].postMessage(source.id)
    return ports[0].close()
  }
  if (data !== 'stopped') return
  for (const [interrupt, id] of open) if (id === source?.id) interrupt()
})

function failed(message: string, status: number) {
  return new Response(message + '\n', {
    status,
    headers: { 'Content-Type': 'text/plain' },
  })
}

// Resolve the live lease on every request. The worker can restart while
// a tab is open, and another tab can be navigating away from a busy shell.
async function owner() {
  const { held } = await navigator.locks.query()
  const owner = held?.find((lock) => lock.name === PREVIEW_LOCK)?.clientId
  if (!owner) return
  const prefix = PREVIEW_LOCK + '/'
  const binding = held?.find(
    (lock) => lock.clientId === owner && lock.name?.startsWith(prefix),
  )
  const id = binding?.name?.slice(prefix.length)
  const page = id ? await worker.clients.get(id) : undefined
  return page && new URL(page.url).pathname === RESERVED ? page : undefined
}

async function ask(
  request: Request,
  url: URL,
  clientId: string,
  finish: () => void,
) {
  const shell = clientId ? await owner().catch(() => undefined) : undefined
  if (!shell || open.size >= MAX_ACTIVE + MAX_WAITING) {
    finish()
    return failed(
      shell
        ? 'Too many preview requests'
        : 'Open this preview from its Potty tab',
      503,
    )
  }

  const { port1: reply, port2 } = new MessageChannel()
  let bytes = 0
  let next = Promise.withResolvers<Reply>()
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined
  let upload = request.body?.getReader()
  let timer: ReturnType<typeof setTimeout>
  function deadline() {
    clearTimeout(timer)
    timer = setTimeout(() => cancel('Preview request timed out'), IDLE)
  }
  const interrupt = () => cancel('The guest has stopped')
  const abort = () => cancel('Preview request cancelled')
  function end() {
    if (!open.delete(interrupt)) return
    clearTimeout(timer)
    buffered -= bytes
    request.signal.removeEventListener('abort', abort)
    reply.close()
    finish()
  }
  function cancel(error: string) {
    if (!open.has(interrupt)) return
    void upload?.cancel().catch(() => {})
    reply.postMessage('cancel')
    // An error may arrive between pulls, when no read is waiting for it.
    stream?.error(Error(error))
    next.resolve({ error })
    end()
  }
  open.set(interrupt, shell.id)
  request.signal.addEventListener('abort', abort)
  reply.onmessage = ({ data }: MessageEvent<Reply>) => {
    if ('error' in data) cancel(data.error)
    else next.resolve(data)
  }

  try {
    request.signal.throwIfAborted()
    let body: ArrayBuffer | null = null
    if (upload) {
      // Content-Length is optional. Charge each chunk before retaining it,
      // and keep the reservation until the guest finishes with this request.
      const buffer = new ArrayBuffer(0, { maxByteLength: MAX_BODY })
      const view = new Uint8Array(buffer)
      deadline()
      for (;;) {
        const part = await upload.read()
        if (part.done) break
        const size = part.value.byteLength
        const oversized = bytes + size > MAX_BODY
        if (oversized || buffered + size > BODY_BUDGET) {
          const message = oversized
            ? 'Request body exceeds 8 MiB'
            : 'Preview body budget exceeded'
          cancel(message)
          return failed(message, oversized ? 413 : 503)
        }
        buffer.resize(bytes + size)
        view.set(part.value, bytes)
        bytes += size
        buffered += size
      }
      upload = undefined
      if (!open.has(interrupt)) return failed('Preview upload interrupted', 502)
      body = buffer.transferToFixedLength()
    }
    // The shell or guest can disappear without closing its message port.
    deadline()
    shell.postMessage(
      {
        clientId,
        path: url.pathname + url.search,
        method: request.method,
        headers: [...request.headers],
        body,
      },
      body ? [port2, body] : [port2],
    )
    const head = await next.promise
    if (!('status' in head)) {
      end()
      return failed('error' in head ? head.error : 'Invalid guest reply', 502)
    }
    const headers = previewHeaders(head.headers, {
      port: BRANCH.port,
      site: location.origin,
      url: url.href,
    })
    // These responses must not carry a body, not even an empty stream.
    if ([204, 205, 304].includes(head.status) || request.method === 'HEAD') {
      reply.postMessage('cancel')
      end()
      return new Response(null, { status: head.status, headers })
    }
    const response = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          stream = controller
          deadline()
        },
        async pull(controller) {
          deadline()
          next = Promise.withResolvers<Reply>()
          reply.postMessage('pull')
          const value = await next.promise
          if (!open.has(interrupt)) return
          if ('chunk' in value) {
            deadline()
            return controller.enqueue(value.chunk)
          }
          if ('done' in value) controller.close()
          else controller.error(Error('Guest response interrupted'))
          end()
        },
        cancel: abort,
      },
      { highWaterMark: 0 },
    )
    return new Response(response, { status: head.status, headers })
  } catch (error) {
    cancel(error.message)
    return failed(error.message, 502)
  }
}
