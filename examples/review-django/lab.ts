import { createEnvironment } from '@potty/session/environment'
import { mountPreview } from '@potty/session/preview'

const config = await (await fetch('/config.json')).json()
const artifact = {
  bytes: new Uint8Array(await (await fetch('/workshop.bin')).arrayBuffer()),
  sha256: config.sha256,
}
const root = document.querySelector('main')!
const output = document.querySelector('output')!
const buttons = document.querySelectorAll('button')
type Action = 'start' | 'restart' | 'reset' | 'stop'
let app: ReturnType<typeof createEnvironment> | undefined
let display: ReturnType<typeof mountPreview> | undefined
let pending: Action | undefined
let generation = 0
function controls() {
  const allowed = {
    start: !pending && (!app || app.state === 'disposed'),
    restart: !pending && app?.state === 'ready',
    reset: !pending && app?.state === 'ready',
    stop: app && app.state !== 'disposed' && pending !== 'stop',
  }
  for (const button of buttons)
    button.disabled = !allowed[button.dataset.action as Action]
}
async function run(action: Action) {
  const current = ++generation
  pending = action
  output.value = action === 'restart' ? 'Restarting Django…' : 'Working…'
  display?.dispose()
  root.replaceChildren()
  try {
    if (action === 'start') {
      app = createEnvironment({
        artifact,
        disk: config.disk,
        onProgress(step) {
          if (pending === 'start')
            output.value =
              step === 'services'
                ? 'Starting Django and Rust…'
                : 'Preparing Linux…'
        },
      })
    }
    if (!app) throw Error('Start the workshop first')
    controls()
    if (action === 'start') await app.start()
    else if (action === 'restart') await app.restart('workshops')
    else if (action === 'reset') await app.reset()
    else await app.dispose()
    if (current !== generation) return
    if (app.state === 'ready') {
      display = mountPreview(root, {
        environment: app,
        origin: config.preview.replace('{slot}', crypto.randomUUID()),
      })
      await display.ready
    } else if (app.state === 'disposed') {
      const message = document.createElement('p')
      message.textContent = 'Workshop closed. Start again for a fresh schedule.'
      root.append(message)
    }
    if (current === generation) output.value = app.state
  } catch (error) {
    if (current === generation) output.value = 'failed ' + String(error)
  } finally {
    if (current === generation) {
      pending = undefined
      controls()
    }
  }
}
for (const button of buttons)
  button.onclick = () => run(button.dataset.action as Action)
controls()
window.addEventListener('pagehide', () => void app?.dispose())
