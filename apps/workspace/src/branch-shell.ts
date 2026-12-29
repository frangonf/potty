// The top page of a preview tab. It connects to the Potty tab that opened it,
// drops that reference, and only then loads the branch in a frame.
import { RESERVED, PREVIEW_LOCK } from './branch-http.ts'

const host = document.querySelector<HTMLMetaElement>(
  'meta[name="potty-host"]',
)!.content
const notice = document.querySelector<HTMLElement>('#notice')!
const owner = window.opener as Window | null

// Two connected shells on one origin would mix requests from two guests.
const lease = Promise.withResolvers<void>()
function claimOrigin(name: string) {
  return new Promise<boolean>((resolve) => {
    void navigator.locks.request(name, { ifAvailable: true }, (lock) => {
      resolve(!!lock)
      return lock ? lease.promise : undefined
    })
  })
}

// Ask through this document's controller. Web Locks and service workers
// assign different IDs, even to the same window. No branch code is needed.
async function clientOf(doc: Document) {
  const controller = doc.defaultView?.navigator.serviceWorker.controller
  if (!controller) throw Error('Preview has no controller')
  const { port1, port2 } = new MessageChannel()
  const id = Promise.withResolvers<string>()
  const timer = setTimeout(
    () => id.reject(Error('Preview identity timed out')),
    5000,
  )
  try {
    port1.onmessage = ({ data }) => {
      if (typeof data === 'string' && data) id.resolve(data)
    }
    controller.postMessage('identify', [port2])
    return await id.promise
  } finally {
    clearTimeout(timer)
    port1.close()
  }
}

async function connect() {
  if (!owner || !(await claimOrigin(PREVIEW_LOCK))) {
    owner?.postMessage('potty-busy', host)
    return location.replace(RESERVED + 'note.html')
  }
  await navigator.serviceWorker.register(RESERVED + 'sw.js', { scope: '/' })
  await navigator.serviceWorker.ready
  // A new registration may already be active while clients.claim() is still pending.
  if (!navigator.serviceWorker.controller) {
    await new Promise<void>((resolve, reject) => {
      const timeout = AbortSignal.timeout(5000)
      timeout.onabort = () => reject(Error('Preview was not claimed'))
      navigator.serviceWorker.addEventListener(
        'controllerchange',
        () => resolve(),
        {
          once: true,
          signal: timeout,
        },
      )
    })
  }
  // Keep the service worker's own client ID visible for this lease, even if
  // the worker is suspended between two requests.
  if (!(await claimOrigin(PREVIEW_LOCK + '/' + (await clientOf(document)))))
    throw Error('Cannot claim preview')
  const [initial, control] = await new Promise<[MessagePort, MessagePort]>(
    (resolve) => {
      addEventListener('message', (event) => {
        if (
          event.source === owner &&
          event.origin === host &&
          event.data === 'potty-ports' &&
          event.ports[0] &&
          event.ports[1]
        )
          resolve([event.ports[0], event.ports[1]])
      })
      owner.postMessage('potty-ready', host)
    },
  )
  // Branch code shares this origin. Do not leave it a way to navigate Potty.
  window.opener = null

  const clients = new WeakMap<Document, Promise<string | undefined>>()
  function showFrame() {
    const frame = document.createElement('iframe')
    frame.title = 'Branch preview'
    frame.addEventListener('load', () => {
      document.title = frame.contentDocument?.title || 'Branch preview'
    })
    frame.src = '/'
    document.body.append(frame)
    return frame
  }

  let stopped = false
  let frame = showFrame()
  let requests = initial
  navigator.serviceWorker.addEventListener('message', async (event) => {
    const reply = event.ports[0]
    if (!reply) return
    const doc = frame.contentDocument
    if (doc && !clients.has(doc))
      clients.set(
        doc,
        clientOf(doc).catch(() => {
          // A worker can stop during identification. Fail this request,
          // then allow the current document to try again.
          clients.delete(doc)
          return undefined
        }),
      )
    const id = doc && (await clients.get(doc))
    if (
      stopped ||
      !id ||
      doc !== frame.contentDocument ||
      event.source !== navigator.serviceWorker.controller ||
      event.data?.clientId !== id
    ) {
      reply.postMessage({ error: 'Open this preview from its Potty tab' })
      return reply.close()
    }
    const { clientId, ...request } = event.data
    const body = request.body
    requests.postMessage(request, body ? [reply, body] : [reply])
  })
  navigator.serviceWorker.startMessages()

  function close() {
    if (stopped) return
    stopped = true
    frame.remove()
    requests.close()
    navigator.serviceWorker.controller?.postMessage('stopped')
    control.postMessage('closed')
    control.close()
    lease.resolve()
  }
  control.onmessage = ({ data, ports }) => {
    if (data === 'reload' && ports[0] && !stopped) {
      // The old document and the old request port leave together. An
      // upload buffered across this boundary belongs to neither new one.
      navigator.serviceWorker.controller?.postMessage('stopped')
      frame.remove()
      requests.close()
      requests = ports[0]
      frame = showFrame()
      return
    }
    close()
    // A disconnected receiver cannot know whether the publisher stopped.
    const reason = data === 'disconnected' ? 'disconnected' : 'stopped'
    location.replace(RESERVED + 'note.html#' + reason)
  }
  window.addEventListener('pagehide', close, { once: true })
}

connect().catch((error) => {
  lease.resolve()
  notice.textContent = 'Preview failed: ' + error.message
  notice.hidden = false
})
