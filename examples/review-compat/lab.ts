import { createEnvironment } from '@potty/session/environment'
import { mountPreview } from '@potty/session/preview'

const config = await (await fetch('/config.json')).json()
const app = createEnvironment({
  artifact: {
    bytes: new Uint8Array(await (await fetch('/app.bin')).arrayBuffer()),
    sha256: config.sha256,
  },
  disk: config.disk,
})
const status = document.querySelector('output')!
const root = document.querySelector('main')!
function button(text: string, action: () => Promise<void>) {
  const button = document.createElement('button')
  button.textContent = text
  button.onclick = async () => {
    status.value = 'working'
    try {
      await action()
      if (app.state !== 'disposed') {
        await mountPreview(root, {
          environment: app,
          origin: config.preview.replace('{slot}', crypto.randomUUID()),
        }).ready
      }
      status.value = app.state
    } catch (error) {
      status.value = 'failed ' + String(error)
    }
  }
  document.querySelector('nav')!.append(button)
}
button('Start', () => app.start())
button('Restart Hono', () => app.restart('hono'))
button('Restart Express', () => app.restart('express'))
button('Reset', () => app.reset())
button('Stop', () => app.dispose())
window.addEventListener('pagehide', () => void app.dispose())
