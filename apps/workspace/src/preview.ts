import { createGuest } from '@potty/session/guest'
import type { Attachment } from '@potty/session'
import { mountTerminal } from '../../../packages/client-core/src/index.ts'

type Build = { name: string; url: string; sha256: string }
declare const PREVIEW_BUILDS: [Build]
const [after] = PREVIEW_BUILDS
const start = document.querySelector<HTMLButtonElement>('#start')!
const stop = document.querySelector<HTMLButtonElement>('#stop')!
const status = document.querySelector<HTMLOutputElement>('#status')!
const pane = document.querySelector<HTMLElement>('#after')!
const digest = document.querySelector('code')!
digest.textContent = after.sha256.slice(0, 12)
digest.title = after.sha256

let current: AbortController | undefined
function finish(message: string) {
  const last = current
  current = undefined
  last?.abort()
  start.disabled = false
  stop.disabled = true
  pane.textContent = 'Guest stopped'
  status.textContent = message
}
async function open(build: Build, container: HTMLElement, signal: AbortSignal) {
  const guest = await createGuest({ tools: [build], memoryMiB: 256, signal })
  if (signal.aborted) return guest.dispose()
  let attachment: Attachment | undefined
  const view = mountTerminal(
    container,
    (event) => attachment?.send(event) ?? false,
    { fontSize: 14 },
  )
  signal.addEventListener(
    'abort',
    () => {
      view.dispose()
      void guest.dispose()
    },
    { once: true },
  )
  attachment = await guest.create(
    (event) => {
      if (signal.aborted) return
      if (event.type === 'snapshot') view.render(event.snapshot)
      if (event.type === 'error') finish(event.message)
      if (event.type === 'exit') finish('Exited with code ' + event.exitCode)
    },
    { name: build.name, argv: ['/tmp/potty-bin/' + build.name] },
  )
  signal.throwIfAborted()
  view.resize()
  view.status('Browser Linux')
  view.focus()
}
start.onclick = async () => {
  const { signal } = (current = new AbortController())
  start.disabled = true
  stop.disabled = false
  status.textContent = 'Loading guest…'
  try {
    await open(after, pane, signal)
    if (!signal.aborted) status.textContent = 'Running'
  } catch (e) {
    if (!signal.aborted) finish(e.message)
  }
}
stop.onclick = () => finish('Stopped')
window.addEventListener('pagehide', () => finish('Stopped'))
