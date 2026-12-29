import { connectPreview } from './branch-tab.ts'
import {
  createGuest,
  type GuestOptions,
  type GuestWorkspace,
} from '@potty/session/guest'
import type { Attachment } from '@potty/session'
import { mountTerminal } from '../../../packages/client-core/src/index.ts'

// Written by packaging/branch.mjs from a reviewed manifest.
declare const DISTRO: string
declare const APP: NonNullable<GuestOptions['app']>

const site = document.querySelector<HTMLMetaElement>(
  'meta[name="potty-preview"]',
)!.content
const button = (id: string) =>
  document.querySelector<HTMLButtonElement>('#' + id)!
const [start, open, reset, stop] = ['start', 'open', 'reset', 'stop'].map(
  button,
) as [
  HTMLButtonElement,
  HTMLButtonElement,
  HTMLButtonElement,
  HTMLButtonElement,
]
const status = document.querySelector<HTMLOutputElement>('#status')!
const panes = {
  log: document.querySelector<HTMLElement>('#log')!,
  shell: document.querySelector<HTMLElement>('#shell')!,
}

let current: AbortController | undefined
let guest: Promise<GuestWorkspace> | undefined
// One control port per open preview. They stay in this page because a
// terminated worker cannot tell anyone that it has gone.
const previews = new Set<MessagePort>()
let opening = new AbortController()
function finish(message: string) {
  for (const preview of previews) {
    preview.postMessage('stopped')
    preview.close()
  }
  previews.clear()
  current?.abort()
  current = guest = undefined
  start.disabled = false
  open.disabled = reset.disabled = stop.disabled = true
  for (const pane of Object.values(panes)) pane.textContent = 'Guest stopped'
  status.textContent = message
}

// Requests made before the guest is ready wait in the message port.
function openPreview(running: Promise<GuestWorkspace>, signal: AbortSignal) {
  const pending = AbortSignal.any([signal, opening.signal])
  const opened = connectPreview(site, pending, (requests, control) => {
    previews.add(control)
    control.onmessage = ({ data }) => {
      if (data === 'closed') {
        previews.delete(control)
        control.close()
      }
    }
    // A failed start calls finish(), which reports to every preview.
    running.then((ready) => ready.app!.serve(requests)).catch(() => {})
  })
  if (!opened)
    status.textContent = 'Allow pop-ups for this page, then open the preview'
}

async function terminal(
  ready: GuestWorkspace,
  pane: HTMLElement,
  name: string,
  argv: string[],
  signal: AbortSignal,
) {
  let attachment: Attachment | undefined
  const view = mountTerminal(
    pane,
    (event) => attachment?.send(event) ?? false,
    { fontSize: 14 },
  )
  signal.addEventListener('abort', () => view.dispose(), { once: true })
  attachment = await ready.create(
    (event) => {
      if (signal.aborted) return
      if (event.type === 'snapshot') view.render(event.snapshot)
      if (event.type === 'error') view.status(event.message)
      if (event.type === 'exit') view.status('Exited')
    },
    { name, argv },
  )
  view.resize()
  view.status('Browser Linux')
}

// Each reset ends the guest's sessions, so terminals have a shorter life.
let views: AbortController | undefined
async function openTerminals(ready: GuestWorkspace, signal: AbortSignal) {
  views = new AbortController()
  const life = AbortSignal.any([signal, views.signal])
  await Promise.all([
    terminal(
      ready,
      panes.log,
      'Server log',
      ['/bin/sh', '-c', 'exec tail -n +1 -f /tmp/potty-app.log'],
      life,
    ),
    terminal(ready, panes.shell, 'Shell', ['/bin/sh', '-i'], life),
  ])
}

async function launch() {
  const { signal } = (current = new AbortController())
  start.disabled = true
  open.disabled = stop.disabled = false
  status.textContent = 'Starting…'
  const began = performance.now()
  guest = createGuest({ distro: DISTRO, app: APP, signal })
  // The page loads while Linux boots. window.open needs this click.
  openPreview(guest, signal)
  try {
    const ready = await guest
    if (signal.aborted) return void ready.dispose()
    signal.addEventListener('abort', () => void ready.dispose(), { once: true })
    const seconds = ((performance.now() - began) / 1000).toFixed(1)
    await openTerminals(ready, signal)
    signal.throwIfAborted()
    status.textContent = `Server ready in ${seconds} s`
    reset.disabled = false
  } catch (error) {
    if (!signal.aborted) finish(error.message)
  }
}
start.onclick = launch
open.onclick = () => {
  if (guest && current) openPreview(guest, current.signal)
}
reset.onclick = async () => {
  if (!guest || !current) return
  const { signal } = current
  open.disabled = reset.disabled = true
  opening.abort()
  opening = new AbortController()
  status.textContent = 'Resetting…'
  views?.abort()
  try {
    const ready = await guest
    const began = performance.now()
    await ready.app!.reset()
    signal.throwIfAborted()
    for (const preview of previews) {
      const channel = new MessageChannel()
      await ready.app!.serve(channel.port1)
      signal.throwIfAborted()
      preview.postMessage('reload', [channel.port2])
    }
    const elapsed = Math.round(performance.now() - began)
    await openTerminals(ready, signal)
    signal.throwIfAborted()
    status.textContent = `Guest restored in ${elapsed} ms`
    open.disabled = reset.disabled = false
  } catch (error) {
    if (!signal.aborted) finish(error.message)
  }
}
stop.onclick = () => finish('Stopped')
window.addEventListener('pagehide', () => finish('Stopped'))
