// The top page of a preview tab. It connects to the Potty tab that opened it,
// drops that reference, and only then loads the branch in a frame.
import { RESERVED } from './branch-http.ts'

const host = document.querySelector<HTMLMetaElement>(
  'meta[name="potty-host"]',
)!.content
const notice = document.querySelector<HTMLElement>('#notice')!
const owner = window.opener as Window | null

// Two connected shells on one origin would mix requests from two guests.
const lease = Promise.withResolvers<void>()
function claimOrigin() {
  return new Promise<boolean>((resolve) => {
    void navigator.locks.request(
      'potty-preview',
      { ifAvailable: true },
      (lock) => {
        resolve(!!lock)
        return lock ? lease.promise : undefined
      },
    )
  })
}

async function connect() {
  if (!owner || !(await claimOrigin())) {
    owner?.postMessage('potty-busy', host)
    return location.replace(RESERVED + 'note.html')
  }
  await navigator.serviceWorker.register(RESERVED + 'sw.js', { scope: '/' })
  await navigator.serviceWorker.ready
  const [requests, control] = await new Promise<[MessagePort, MessagePort]>(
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

  const frame = document.createElement('iframe')
  frame.title = 'Branch preview'
  let stopped = false
  navigator.serviceWorker.addEventListener('message', (event) => {
    const reply = event.ports[0]
    if (!reply) return
    if (stopped) {
      reply.postMessage({ error: 'The guest has stopped' })
      return reply.close()
    }
    const body = event.data.body
    requests.postMessage(event.data, body ? [reply, body] : [reply])
  })
  navigator.serviceWorker.startMessages()
  control.onmessage = ({ data }) => {
    // Interrupt uploads too, before they can reach a replacement guest.
    navigator.serviceWorker.controller?.postMessage('stopped')
    if (data === 'reload') return frame.contentWindow?.location.reload()
    stopped = true
    frame.remove()
    requests.close()
    control.close()
    // The service worker sees the original client URL after a history change.
    // Navigate away so the stopped tab can never be selected as a shell.
    location.replace(RESERVED + 'note.html#stopped')
    lease.resolve()
  }
  frame.addEventListener('load', () => {
    document.title = frame.contentDocument?.title || 'Branch preview'
  })
  frame.src = '/'
  document.body.append(frame)
}

connect().catch((error) => {
  lease.resolve()
  notice.textContent = 'Preview failed: ' + error.message
  notice.hidden = false
})
