// Runs on the preview origin. Static files come from that origin's host.
// Backend paths go to the preview shell, which holds the port to the guest.
import { isBackend, previewHeaders, RESERVED } from './branch-http.ts'

declare const BRANCH: { port: number; backend: string[] }
type Client = {
  url: string
  postMessage(value: unknown, transfer: Transferable[]): void
}
type Worker = {
  addEventListener(
    type: 'install' | 'activate' | 'fetch' | 'message',
    listener: (event: {
      request: Request
      waitUntil(work: Promise<unknown>): void
      respondWith(response: Promise<Response>): void
    }) => void,
  ): void
  skipWaiting(): Promise<void>
  clients: {
    claim(): Promise<void>
    matchAll(options: {
      type: 'window'
      includeUncontrolled: boolean
    }): Promise<Client[]>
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
  event.respondWith(ask(event.request, url, finished.resolve))
})

// The shell reports a stopped guest. Its open replies cannot arrive any more.
const open = new Set<() => void>()
worker.addEventListener('message', () => {
  for (const interrupt of open) interrupt()
})

function failed(message: string, status: number) {
  return new Response(message + '\n', {
    status,
    headers: { 'Content-Type': 'text/plain' },
  })
}

async function ask(request: Request, url: URL, finish: () => void) {
  const { port1: reply, port2 } = new MessageChannel()
  let settle: ((reply: Reply) => void) | undefined
  const next = () => new Promise<Reply>((resolve) => (settle = resolve))
  const interrupt = () => settle?.({ error: 'The guest has stopped' })
  open.add(interrupt)
  const end = () => {
    open.delete(interrupt)
    reply.close()
    finish()
  }
  reply.onmessage = ({ data }: MessageEvent<Reply>) => settle?.(data)
  const pages = await worker.clients.matchAll({
    type: 'window',
    includeUncontrolled: true,
  })
  const shell = pages.find((page) => new URL(page.url).pathname === RESERVED)
  if (!shell) {
    end()
    return failed('Open this preview from its Potty tab', 503)
  }
  const body = ['GET', 'HEAD'].includes(request.method)
    ? null
    : await request.arrayBuffer()
  const first = next()
  shell.postMessage(
    {
      path: url.pathname + url.search,
      method: request.method,
      headers: [...request.headers],
      body,
    },
    [port2],
  )
  request.signal.addEventListener('abort', () => {
    reply.postMessage('cancel')
    end()
  })
  const head = await first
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
  if ([204, 205, 304].includes(head.status)) {
    reply.postMessage('cancel')
    end()
    return new Response(null, { status: head.status, headers })
  }
  const stream = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const part = next()
        reply.postMessage('pull')
        const value = await part
        if ('chunk' in value) return controller.enqueue(value.chunk)
        if ('done' in value) controller.close()
        else controller.error(Error('Guest response interrupted'))
        end()
      },
      cancel() {
        reply.postMessage('cancel')
        end()
      },
    },
    { highWaterMark: 0 },
  )
  return new Response(stream, { status: head.status, headers })
}
