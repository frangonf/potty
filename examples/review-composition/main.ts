// A standalone SDK consumer. A trusted host selects the two review IDs,
// expected artifact digests, disk plan and preview site in config.json.
import { createComposition, type LinkMethod } from '@potty/session/composition'
import {
  createEnvironment,
  loadReview,
  type ServiceGrant,
} from '@potty/session/environment'
import { mountPreview, type Preview } from '@potty/session/preview'

const config = await (await fetch('/config.json')).json()
async function load(id: string) {
  const { artifact, metadata } = await loadReview(id)
  const app = createEnvironment({ artifact, disk: config.node })
  const label = metadata.repository + ' #' + metadata.pr + ' @ ' + metadata.sha
  return { app, label, expiresAt: metadata.expiresAt }
}
const front = await load(config.front)
const back = await load(config.back)
const group = createComposition(config.plan, {
  reviews: { front: front.app, back: back.app },
})
const status = document.querySelector('output')!
document.querySelector('p')!.textContent =
  front.label +
  ' · app → ' +
  back.label +
  ' · app. Health check GET /api/notes. Grants cover every path of this service.'
let panel: Preview | undefined
let current: ServiceGrant | undefined
function button(label: string, action: () => unknown) {
  const item = document.createElement('button')
  item.textContent = label
  item.onclick = async () => {
    item.disabled = true
    try {
      await action()
    } catch (error) {
      status.textContent = String(error)
    } finally {
      item.disabled = false
    }
  }
  document.querySelector('nav')!.append(item)
}
button('Run both', async () => {
  await group.start()
  if (panel) return
  panel = mountPreview(document.querySelector('main')!, {
    environment: front.app,
    origin: config.preview.replace('{slot}', crypto.randomUUID()),
  })
  await panel.ready
  status.textContent = 'Original API'
})
async function connect(methods: LinkMethod[]) {
  const expiresAt = Math.min(
    Date.now() + 300000,
    front.expiresAt,
    back.expiresAt,
  )
  const grant = await group.connect('notes', { methods, expiresAt })
  grant.signal.throwIfAborted()
  current = grant
  grant.signal.addEventListener(
    'abort',
    () => {
      current = undefined
      status.textContent = 'Original API'
      if (group.state === 'ready') panel?.refresh()
    },
    { once: true },
  )
  status.textContent =
    'Backend API · ' +
    methods.join(', ') +
    ' until ' +
    new Date(expiresAt).toLocaleTimeString()
  panel!.refresh()
}
button('Allow GET for up to 5 minutes', () => connect(['GET']))
button('Allow GET and POST for up to 5 minutes', () => connect(['GET', 'POST']))
button('Revoke', () => current?.close())
button('Reset backend', async () => {
  await back.app.reset()
  status.textContent = 'Backend reset'
})
button('Stop', async () => {
  await group.dispose()
  status.textContent = 'Disposed'
})
window.addEventListener('pagehide', () => {
  void group.dispose()
})
