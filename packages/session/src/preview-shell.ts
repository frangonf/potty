// This installed bootstrap is the only document the owner talks to. Branch
// content stays on this disposable site. No token, filesystem or owner API
// ever travels through the channel.
const host = 'https://owner.invalid'
const owner =
  window.parent === window ? (window.opener as Window | null) : window.parent
const status = document.querySelector('p')!
let control: MessagePort | undefined
let requests: MessagePort | undefined
let frame: HTMLIFrameElement | undefined
let unregister: (() => void) | undefined
let stopped = false
let revision = 0
let reportRevision = false
function disconnect() {
  const old = frame
  frame = undefined
  requests?.close()
  requests = undefined
  if (old) {
    old.remove()
    navigator.serviceWorker.controller?.postMessage('interrupt')
  }
}
function stop(close = true) {
  if (stopped) return
  stopped = true
  unregister?.()
  disconnect()
  control?.postMessage('closed')
  control?.close()
  status.hidden = false
  status.textContent = 'This preview is disconnected.'
  if (close && window === window.top) window.close()
}
async function identify(doc: Document) {
  const controller = doc.defaultView?.navigator.serviceWorker.controller
  if (!controller) throw Error('Missing application controller')
  const { port1, port2 } = new MessageChannel()
  const id = Promise.withResolvers<string>()
  const timeout = setTimeout(
    () => id.reject(Error('Unknown browser client')),
    3000,
  )
  try {
    port1.onmessage = ({ data }) => id.resolve(data)
    controller.postMessage('identify', [port2])
    return await id.promise
  } finally {
    clearTimeout(timeout)
    port1.close()
  }
}
async function connect() {
  if (!owner) return stop()
  // An unrelated frame or popup must not install a worker. Wait until
  // the trusted owner has transferred the display capability.
  const handshake = Promise.withResolvers<MessagePort>()
  function greet(event: MessageEvent) {
    if (
      event.source !== owner ||
      event.origin !== host ||
      event.data !== 'potty-view' ||
      !event.ports[0]
    )
      return
    window.removeEventListener('message', greet)
    handshake.resolve(event.ports[0])
  }
  window.addEventListener('message', greet)
  owner.postMessage('potty-view-ready', host)
  control = await handshake.promise
  window.opener = null
  window.addEventListener('pagehide', () => stop(false), { once: true })
  const registration = await navigator.serviceWorker.register('/potty-sw.js', {
    scope: '/',
  })
  const remove = registration.unregister.bind(registration)
  unregister = () => void remove().catch(() => {})
  if (stopped) return unregister()
  await navigator.serviceWorker.ready
  if (!navigator.serviceWorker.controller)
    await new Promise<void>((resolve, reject) => {
      const signal = AbortSignal.timeout(6000)
      signal.onabort = () => reject(Error('Application controller timed out'))
      navigator.serviceWorker.addEventListener(
        'controllerchange',
        () => resolve(),
        { once: true, signal },
      )
    })
  if (stopped) return
  const identities = new WeakMap<Document, Promise<string | undefined>>()
  navigator.serviceWorker.addEventListener('message', async (event) => {
    const reply = event.ports[0]
    if (!reply) return
    const doc = frame?.contentDocument
    if (doc && !identities.has(doc))
      identities.set(
        doc,
        identify(doc).catch(() => {
          identities.delete(doc)
          return undefined
        }),
      )
    const id = doc && (await identities.get(doc))
    if (
      !id ||
      !requests ||
      stopped ||
      doc !== frame?.contentDocument ||
      event.source !== navigator.serviceWorker.controller ||
      event.data?.clientId !== id
    ) {
      reply.postMessage({ error: 'This document has no guest access' })
      reply.close()
      return
    }
    const { clientId, ...request } = event.data
    requests.postMessage(
      request,
      request.body ? [reply, request.body] : [reply],
    )
  })
  navigator.serviceWorker.startMessages()
  window.addEventListener('message', (event) => {
    if (
      !frame ||
      event.source !== frame.contentWindow ||
      event.origin !== location.origin
    )
      return
    if (event.data?.type === 'potty-websocket' && event.ports[0]) {
      const { path, protocols } = event.data
      control!.postMessage(
        { type: 'potty-websocket', path, protocols, revision },
        [event.ports[0]],
      )
      return
    }
    if (event.data === 'loaded' || event.data === 'failed')
      control!.postMessage(
        reportRevision ? { type: event.data, revision } : event.data,
      )
  })
  control.onmessage = ({ data, ports }) => {
    if (stopped) return
    // A replacement may be superseded during synchronous cancellation
    // before the owner can post it. Only newer revisions are valid.
    if (
      data?.type !== 'display' ||
      !Number.isSafeInteger(data.revision) ||
      data.revision <= revision ||
      !ports[0]
    )
      return stop()
    disconnect()
    revision = data.revision
    reportRevision = data.reportRevision === true
    requests = ports[0]
    frame = document.createElement('iframe')
    frame.title = 'Running application'
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms')
    frame.src = data.path
    status.hidden = true
    document.body.append(frame)
  }
}
connect().catch(() => {
  stop()
  status.textContent = 'Unable to start an isolated preview.'
})
export {}
