// A display consumes an explicit request capability, never a gateway link.
// This entry has no dependency on GuestWorkspace, React or the review app.
import { createAppServer } from './app.ts'
import { serviceHeaders } from './review-http.ts'
import { Request as LocalRequest } from './preview-upload-request.ts'

/** Create a guest service request. Use explicit string, byte or Blob
 * uploads for browsers without Request.body. Use a fresh request per call. */
export function serviceRequest(url: string | URL, init?: RequestInit): Request {
  const target = new URL(url)
  if (
    target.origin !== 'http://localhost' ||
    target.pathname.startsWith('//') ||
    target.hash
  )
    throw Error('Expected http://localhost/ without a port')
  return new LocalRequest(target.href, init)
}

// serviceRequest also serves consumers whose only library is `webworker`.
type Container = typeof globalThis extends {
  HTMLElement: { prototype: infer Element }
}
  ? Element
  : never
type Frame = typeof globalThis extends {
  HTMLIFrameElement: { prototype: infer Element }
}
  ? Element
  : never

export interface PreviewOptions {
  /** A fresh preview origin on a separate cookie site, configured by the host. */
  origin: string
  environment: {
    readonly signal: AbortSignal
    fetch(request: Request, service?: string): Promise<Response>
    webSocket?(
      path: string,
      protocols: string[],
      channel: MessagePort,
      options?: { service?: string; signal?: AbortSignal },
    ): Promise<void>
  }
  service?: string
  path?: string
  signal?: AbortSignal
  title?: string
}
export interface Preview {
  /** Current load. Read again after refresh() to await its replacement. */
  readonly ready: Promise<void>
  readonly closed: Promise<void>
  readonly frame?: Frame
  refresh(): void
  dispose(): void
}

function loading() {
  const task = Promise.withResolvers<void>()
  // Both launch and refresh may be fire-and-forget. Keep the original
  // rejection available to consumers without requiring an observer.
  void task.promise.catch(() => {})
  return task
}

function launch(options: PreviewOptions, container?: HTMLElement): Preview {
  const { environment, origin, service, path = '/' } = options
  const site = new URL(origin)
  if (
    site.origin !== origin ||
    origin === location.origin ||
    !['https:', 'http:'].includes(site.protocol) ||
    (site.protocol === 'http:' &&
      !(
        site.hostname === 'localhost' ||
        site.hostname.endsWith('.localhost') ||
        site.hostname === '127.0.0.1'
      )) ||
    !path.startsWith('/') ||
    path.startsWith('//') ||
    path.includes('\\') ||
    path.startsWith('/__potty/') ||
    path.length > 4096
  )
    throw Error(
      'Expected a separate HTTPS or local preview site and a local path',
    )
  const signal = options.signal
    ? AbortSignal.any([environment.signal, options.signal])
    : environment.signal
  signal.throwIfAborted()
  const address = origin + '/__potty/'
  let frame: HTMLIFrameElement | undefined
  let source: Window | null
  if (container) {
    frame = document.createElement('iframe')
    frame.title = options.title ?? 'Application preview'
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms')
    frame.referrerPolicy = 'no-referrer'
    frame.src = address
    container.append(frame)
    source = frame.contentWindow
  } else source = window.open(address, '_blank')
  if (!source) {
    frame?.remove()
    throw Error('Allow pop-ups to open this preview')
  }
  let connected = loading()
  const finished = Promise.withResolvers<void>()
  let endpoint: MessagePort | undefined
  let control: MessagePort | undefined
  let closed = false
  let revision = 0
  let legacy = false
  let sockets = new AbortController()
  let active = 0
  const server = createAppServer(async (path, init) => {
    if (
      path.startsWith('//') ||
      path.includes('\\') ||
      path.length > 8192 ||
      path.startsWith('/__potty/')
    )
      throw Error('Invalid application path')
    const request = serviceRequest('http://localhost' + path, {
      ...init,
      headers: serviceHeaders(new Headers(init.headers)),
      redirect: 'error',
      credentials: 'omit',
    })
    return environment.fetch(request, service)
  })
  let deadline = setTimeout(
    () => close(Error('Preview handshake timed out')),
    15000,
  )
  function dispose() {
    close(Error('Preview closed'))
  }
  function close(error: Error) {
    if (closed) return
    closed = true
    clearTimeout(deadline)
    signal.removeEventListener('abort', dispose)
    window.removeEventListener('message', greet)
    window.removeEventListener('pagehide', dispose)
    sockets.abort()
    server.cancelAll()
    endpoint?.close()
    control?.postMessage('stop')
    control?.close()
    if (frame) frame.remove()
    else if (!control && source && !source.closed) source.close()
    connected.reject(error)
    finished.resolve()
  }
  function refresh() {
    if (!control || closed) throw Error('Preview unavailable')
    if (legacy)
      throw Error(
        'Reopen this display or update the preview assets to refresh.',
      )
    if (revision) {
      connected.reject(
        new DOMException('Preview load superseded', 'AbortError'),
      )
      connected = loading()
    }
    const next = ++revision
    clearTimeout(deadline)
    deadline = setTimeout(() => {
      if (next === revision) close(Error('Application load timed out'))
    }, 60000)
    const previous = sockets
    sockets = new AbortController()
    endpoint?.close()
    server.cancelAll()
    previous.abort()
    // Transport cancellation may synchronously dispose or refresh us.
    if (closed || next !== revision) return
    const { port1, port2 } = new MessageChannel()
    endpoint = port1
    server.serve(port1)
    control.postMessage(
      { type: 'display', path, revision, reportRevision: true },
      [port2],
    )
  }
  function greet(event: MessageEvent) {
    if (
      event.source !== source ||
      event.origin !== origin ||
      event.data !== 'potty-view-ready'
    )
      return
    window.removeEventListener('message', greet)
    const { port1, port2 } = new MessageChannel()
    control = port1
    control.onmessage = ({ data, ports }) => {
      if (closed) return
      if (data?.type === 'potty-websocket' && ports[0]) {
        const channel = ports[0]
        const deny = () => {
          channel.postMessage({ type: 'error' })
          channel.close()
        }
        if (data.revision !== revision || !environment.webSocket || active >= 8)
          return deny()
        active++
        const signal = sockets.signal
        void Promise.resolve()
          .then(() =>
            environment.webSocket!(data.path, data.protocols, channel, {
              service,
              signal,
            }),
          )
          .catch(deny)
          .finally(() => {
            active--
          })
        return
      }
      if (data === 'closed') return dispose()
      // Older installed shells send bare strings. They cannot distinguish
      // two frames, so accept only their initial load on this origin.
      const bare = revision === 1 && typeof data === 'string'
      if (!bare && data?.revision !== revision) return
      const result = bare ? data : data.type
      if (result === 'loaded') {
        legacy = bare
        clearTimeout(deadline)
        connected.resolve()
      } else if (result === 'failed')
        close(Error('Application could not be displayed'))
    }
    source!.postMessage('potty-view', origin, [port2])
    refresh()
  }
  window.addEventListener('message', greet)
  window.addEventListener('pagehide', dispose, { once: true })
  signal.addEventListener('abort', dispose, { once: true })
  return {
    get ready() {
      return connected.promise
    },
    closed: finished.promise,
    frame,
    refresh,
    dispose,
  }
}
export function mountPreview(
  container: Container,
  options: PreviewOptions,
): Preview {
  if (!container?.isConnected) throw Error('Mount the container first')
  // The trusted shell only exchanges messages with its own parent window.
  if (container.ownerDocument !== document)
    throw Error("Call mountPreview in the container's own document")
  return launch(options, container)
}
export function openPreviewTab(options: PreviewOptions): Preview {
  return launch(options)
}
