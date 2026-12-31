import { requestService } from './review-http.ts'
import { MAX_ACTIVE, MAX_WAITING } from './app-limits.ts'
import {
  Request as LocalRequest,
  missingRequestStream,
} from './preview-upload-request.ts'
import { ticketHeader, uploadQueue } from './preview-upload.ts'

type Page = {
  id: string
  type: string
  url: string
  postMessage(message: unknown, transfer: Transferable[]): void
}
type Hooks = {
  addEventListener(
    type: 'install' | 'activate' | 'message' | 'fetch',
    handle: (event: {
      source?: Page
      clientId: string
      request: Request
      data: unknown
      ports: readonly MessagePort[]
      waitUntil(task: Promise<unknown>): void
      respondWith(task: Response | Promise<Response>): void
    }) => void,
  ): void
  skipWaiting(): Promise<void>
  registration: ServiceWorkerRegistration
  clients: {
    claim(): Promise<void>
    matchAll(options: { type: 'window' }): Promise<Page[]>
  }
}
const worker = self as unknown as Hooks
const uploads = missingRequestStream ? uploadQueue() : undefined
const installed = '/__potty/'
const open = new Map<AbortController, { shell: string; client: string }>()
const owner = 'https://owner.invalid'
const csp =
  "default-src 'none'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self' data:; form-action 'self'; base-uri 'self'; frame-ancestors 'self' " +
  owner
// An application shares this disposable origin. It cannot turn the
// installed bootstrap into extra registrations at arbitrary scopes.
worker.addEventListener('install', (event) => {
  if (
    worker.registration.scope !== location.origin + '/' ||
    location.href !== location.origin + '/potty-sw.js'
  )
    return event.waitUntil(
      Promise.reject(Error('Invalid preview worker scope')),
    )
  event.waitUntil(worker.skipWaiting())
})
async function activate() {
  await worker.clients.claim()
  // The host can dispose the shell while register() is still pending.
  // No window remains in that case to unregister the completed install.
  const windows = await worker.clients.matchAll({ type: 'window' })
  if (!windows.some((page) => new URL(page.url).pathname === installed))
    await worker.registration.unregister()
}
worker.addEventListener('activate', (event) => event.waitUntil(activate()))
worker.addEventListener('message', (event) => {
  const { source, data, ports } = event
  if (uploads && source?.id && source.type === 'window') {
    if (ports[0] && (data as { type?: string } | null)?.type === 'offer')
      return event.waitUntil(uploads.offer(source.id, data, ports[0]))
    if (data === 'leave') uploads.clear(source.id)
    if (data === 'interrupt' && new URL(source.url).pathname === installed)
      uploads.clear()
  }
  if (source && data === 'identify' && ports[0]) {
    ports[0].postMessage(source.id)
    ports[0].close()
  }
  if (data === 'interrupt' || data === 'leave')
    for (const [controller, request] of open)
      if (
        (data === 'interrupt' ? request.shell : request.client) === source?.id
      )
        controller.abort()
})

worker.addEventListener('fetch', (event) => {
  const { request, clientId } = event
  const url = new URL(request.url)
  if (
    url.origin !== location.origin ||
    url.pathname.startsWith(installed) ||
    url.pathname === '/potty-sw.js'
  )
    return
  if (
    !['GET', 'HEAD'].includes(request.method) &&
    (request.mode === 'navigate' ||
      (uploads && !request.headers.has(ticketHeader)))
  ) {
    // The loader only repeats a navigation as GET, and some browsers cannot
    // supply a bounded body for XHR either. Never substitute an empty write
    // or a GET navigation.
    event.respondWith(
      new Response(
        'Use same-origin fetch(url, {method, body}) in this preview',
        {
          status: 501,
          headers: {
            'x-potty-transport-error': '1',
            'cache-control': 'no-store',
            'content-security-policy': csp,
          },
        },
      ),
    )
    return
  }
  if (request.mode === 'navigate') {
    event.respondWith(
      new Response(
        '<!doctype html><meta charset=utf-8><title>Application</title><body><script src="/__potty/entry.js"></script>',
        {
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'content-security-policy':
              csp + '; sandbox allow-scripts allow-same-origin allow-forms',
            'referrer-policy': 'no-referrer',
          },
        },
      ),
    )
    return
  }
  const done = Promise.withResolvers<void>()
  event.waitUntil(done.promise)
  event.respondWith(forward(request, url, clientId, done.resolve))
})

async function forward(
  request: Request,
  url: URL,
  clientId: string,
  finish: () => void,
) {
  const controller = new AbortController()
  function end() {
    open.delete(controller)
    finish()
  }
  try {
    const windows = await worker.clients.matchAll({ type: 'window' })
    const shells = windows.filter(
      (page) => new URL(page.url).pathname === installed,
    )
    const shell = shells[0]
    if (
      !clientId ||
      !shell ||
      shells.length !== 1 ||
      open.size >= MAX_ACTIVE + MAX_WAITING ||
      url.pathname.startsWith('//')
    )
      throw Error('Unavailable')
    open.set(controller, { shell: shell.id, client: clientId })
    const target = 'http://localhost' + url.pathname + url.search
    // Copy only what the guest receives. A streamed body cannot inherit
    // keepalive or no-cors, which every sendBeacon() call uses.
    const upload: RequestInit & { duplex: 'half' } = {
      method: request.method,
      headers: request.headers,
      signal: request.signal,
      body: uploads ? await uploads.take(request, clientId) : request.body,
      duplex: 'half',
    }
    const local = new LocalRequest(target, upload)
    if (uploads) local.headers.delete(ticketHeader)
    const response = await requestService(
      {
        postMessage(data, transfer) {
          shell.postMessage({ ...data, clientId }, transfer as Transferable[])
        },
      },
      local,
      controller.signal,
    )
    const headers = new Headers()
    // Never let a PR set cookies, service worker scope, browser policy,
    // cache entries or an external redirect on behalf of this origin.
    for (const name of [
      'content-type',
      'content-language',
      'content-range',
      'accept-ranges',
      'etag',
      'last-modified',
    ]) {
      const value = response.headers.get(name)
      if (value) headers.set(name, value)
    }
    const locationHeader = response.headers.get('location')
    if (locationHeader) {
      const target = new URL(locationHeader, url)
      if (
        target.origin !== location.origin &&
        !['localhost', '127.0.0.1'].includes(target.hostname)
      )
        throw Error('External redirect')
      if (target.pathname.startsWith('//')) throw Error('Invalid redirect')
      headers.set(
        'location',
        location.origin + target.pathname + target.search + target.hash,
      )
    }
    headers.set('content-security-policy', csp)
    headers.set('cache-control', 'no-store')
    headers.set('x-content-type-options', 'nosniff')
    const init = { status: response.status, headers }
    if (!response.body) {
      end()
      return new Response(null, init)
    }
    const pipe = new TransformStream<Uint8Array, Uint8Array>()
    void response.body.pipeTo(pipe.writable).then(end, end)
    return new Response(pipe.readable, init)
  } catch {
    controller.abort()
    end()
    // The guest response allowlist above excludes this bootstrap-only
    // marker. A real application error page remains inspectable.
    return new Response('Application connection unavailable', {
      status: 502,
      headers: { 'x-potty-transport-error': '1' },
    })
  }
}
