import { reviewCapabilities } from '@potty/session/capabilities'
import {
  createEnvironment,
  deriveArtifact,
  type Artifact,
  loadReview,
  readArtifact,
  prepareRuntime,
  type PreparedRuntime,
  type Environment,
} from '@potty/session/environment'
import {
  mountPreview,
  openPreviewTab,
  type Preview,
} from '@potty/session/preview'

const root = document.querySelector('main')!
const status = document.querySelector('output')!
const capabilities = reviewCapabilities()
if (!capabilities.execution || !capabilities.display) {
  status.textContent =
    'Missing browser features — ' + capabilities.missing.join(', ')
  throw Error(status.textContent)
}
const config = await (await fetch('/config.json')).json()
const picker = document.createElement('input')
picker.type = 'file'
picker.accept = '.potty'
picker.setAttribute('aria-label', 'Local review file')
document.querySelector('nav')!.append(picker)
let original: Artifact | undefined
let current: Environment | undefined
let panel: Preview | undefined
let prepared: PreparedRuntime | undefined
const lifetime = new AbortController()
let busy = false
function view(app: Environment) {
  return {
    environment: app,
    origin: config.preview.replace('{slot}', crypto.randomUUID()),
  }
}
function attach(app: Environment) {
  panel = mountPreview(root, view(app))
  return panel.ready
}
function button(label: string, action: () => unknown) {
  const control = document.createElement('button')
  control.textContent = label
  control.onclick = async () => {
    if (busy) return
    busy = true
    try {
      await action()
    } catch (error) {
      status.textContent = String(error)
    } finally {
      busy = false
    }
  }
  document.querySelector('nav')!.append(control)
}

// The hosts of these two fixtures know their exact runtime requirements.
// A generic host can derive them with runtimeTarget() after inspecting a file.
const development = config.mode === 'development'
button(development ? 'Prepare Vite' : 'Prepare Node', async () => {
  if (current || prepared?.available) return
  prepared = await prepareRuntime({
    target: development
      ? {
          runtime: 'vite',
          entry: 'server.mjs',
          memoryMiB: 512,
          service: 'api',
          port: 3000,
        }
      : {
          runtime: 'node',
          entry: 'server.mjs',
          memoryMiB: 384,
          service: 'app',
          port: 3000,
        },
    disk: config.node,
    signal: lifetime.signal,
    onProgress: (step) => {
      status.textContent = step
    },
  })
  status.textContent = 'Interpreter ready'
})

button('Run', async () => {
  if (current) return
  const file = picker.files?.[0]
  const artifact = file
    ? await readArtifact(file, { signal: lifetime.signal })
    : (await loadReview(config.review, lifetime.signal)).artifact
  original = artifact
  current = createEnvironment({
    artifact,
    prepared: prepared?.available ? prepared : undefined,
    signal: lifetime.signal,
    disk: config.node,
    mode: config.mode,
  })
  current.onState((state) => {
    status.textContent = state
  })
  await current.start()
  await attach(current)
})
if (config.mode === 'development') {
  button('Download edited title', async () => {
    if (!current || !original) return
    const signal = current.signal
    const title = (await current.files()).find(
      (file) => file.path === 'Card.jsx',
    )
    if (!title) throw Error('This review has no editable Card.jsx')
    const copy = await deriveArtifact(original, [title], signal)
    const link = document.createElement('a')
    link.download = copy.sha256 + '.potty'
    const url = URL.createObjectURL(
      new Blob([new Uint8Array(copy.bytes)], {
        type: 'application/octet-stream',
      }),
    )
    link.href = url
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 5000)
  })
  button('Edit title', async () => {
    const source = (await current!.files()).find(
      (file) => file.path === 'Card.jsx',
    )!
    const updated = new TextDecoder()
      .decode(source.bytes)
      .replace('Field notes', 'In place')
    await current!.write(source.path, new TextEncoder().encode(updated))
  })
  button('Shell edit', async () => {
    const shell = await current!.openShell(() => {})
    if (
      !shell.send({
        type: 'input',
        text: "sed -i 's/In place/From shell/' Card.jsx; exit\r",
      })
    )
      throw Error('Shell unavailable')
  })
}
button('Open tab', () => openPreviewTab(view(current!)).ready)
button('Refresh', () => panel!.refresh())
button('Reset', async () => {
  await current!.reset()
  await attach(current!)
})
button('Stop', async () => {
  prepared?.dispose()
  await current?.dispose()
  current = undefined
  original = undefined
  status.textContent = 'disposed'
})
window.addEventListener('pagehide', () => {
  lifetime.abort()
  prepared?.dispose()
  void current?.dispose()
})
