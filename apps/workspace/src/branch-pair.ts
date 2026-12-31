import { connectPreview } from './branch-tab.ts'

const meta = (name: string) =>
  document.querySelector<HTMLMetaElement>('meta[name="' + name + '"]')!.content
const button = (name: string) =>
  document.querySelector<HTMLButtonElement>('#' + name)!
const start = button('start')
const stop = button('stop')
const select = button('select')
const pair = button('pair')
const open = button('open')
const role = document.querySelector<HTMLSelectElement>('#role')!
const local = document.querySelector<HTMLTextAreaElement>('#local')!
const peer = document.querySelector<HTMLTextAreaElement>('#peer')!
const status = document.querySelector<HTMLOutputElement>('#status')!
const counter = document.querySelector<HTMLElement>('#counter')!
const connections = document.querySelector<HTMLOutputElement>('#connections')!

let current: AbortController | undefined

function finish(message: string) {
  current?.abort()
  current = undefined
  start.disabled = role.disabled = false
  for (const control of [select, peer, pair, stop, open])
    control.disabled = true
  open.onclick = pair.onclick = null
  local.value = peer.value = ''
  status.textContent = message
}

start.onclick = () => {
  const { signal } = (current = new AbortController())
  const publisher = role.value === 'publish'
  start.disabled = role.disabled = true
  stop.disabled = false
  counter.hidden = !publisher
  connections.textContent = '0'
  status.textContent = 'Starting…'
  const worker = new Worker('/branch-pair-worker.mjs', { type: 'module' })
  const timer = setTimeout(() => finish('Startup timed out'), 60000)
  signal.addEventListener(
    'abort',
    () => {
      clearTimeout(timer)
      // Let the endpoint close active streams. A stuck guest cannot keep access.
      const deadline = setTimeout(() => worker.terminate(), 2000)
      worker.onmessage = ({ data }) => {
        if (data === 'stopped') {
          clearTimeout(deadline)
          worker.terminate()
        }
      }
      worker.postMessage({ type: 'stop' })
    },
    { once: true },
  )
  worker.onerror = () => {
    if (!signal.aborted) finish('Could not load the paired worker')
  }
  worker.onmessage = ({ data }) => {
    if (data.id) {
      clearTimeout(timer)
      local.value = data.id
      select.disabled = peer.disabled = pair.disabled = false
      status.textContent = 'Waiting for a peer ID'
    } else if (data === 'paired') {
      open.disabled = publisher
      status.textContent = publisher
        ? 'Peer allowed on guest port 3000'
        : 'Peer selected · Open the preview'
    } else if (data.connections) {
      connections.textContent = String(data.connections)
    } else finish('Connection failed. Stop both tabs and start again.')
  }
  pair.onclick = () => {
    const id = peer.value.trim()
    if (!/^[a-f0-9]{64}$/.test(id) || id === local.value) {
      status.textContent = 'Enter a different 64-digit peer ID'
      return
    }
    peer.disabled = pair.disabled = true
    worker.postMessage({ type: 'pair', id })
  }
  open.onclick = () => {
    const opened = connectPreview(
      meta('potty-preview'),
      signal,
      (requests, control) => {
        signal.addEventListener(
          'abort',
          () => {
            control.postMessage('disconnected')
            control.close()
          },
          { once: true },
        )
        worker.postMessage({ type: 'serve' }, [requests])
      },
    )
    if (!opened) status.textContent = 'Allow pop-ups to open the preview'
  }
  worker.postMessage({
    type: 'start',
    mode: role.value,
    relay: meta('potty-relay'),
  })
}
select.onclick = () => local.select()
stop.onclick = () => finish('Stopped')
window.addEventListener('pagehide', () => finish('Stopped'))
