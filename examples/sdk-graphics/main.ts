const start = document.querySelector<HTMLButtonElement>('#start')!
const stop = document.querySelector<HTMLButtonElement>('#stop')!
const status = document.querySelector('output')!
const surface = document.querySelector('main')!

start.onclick = () => {
  let worker: Worker
  try {
    worker = new Worker(new URL('./worker.js', import.meta.url), {
      type: 'module',
    })
  } catch {
    status.value = 'Cannot open a module worker.'
    return
  }
  const canvas = document.createElement('canvas')
  canvas.width = 640
  canvas.height = 360
  canvas.tabIndex = 0
  canvas.setAttribute('aria-label', 'Mosaic drawing')
  surface.replaceChildren(canvas)
  status.value = 'Starting Linux…'
  start.disabled = true
  stop.disabled = false
  let running = false
  let closed = false
  let timer = setTimeout(() => finish('Startup timed out'), 90000)
  function finish(reason: string) {
    if (closed) return
    closed = true
    clearTimeout(timer)
    window.removeEventListener('pagehide', leave)
    worker.terminate()
    canvas.remove()
    stop.disabled = true
    stop.onclick = null
    start.disabled = false
    status.value = reason
  }
  const leave = () => finish('Stopped')
  window.addEventListener('pagehide', leave)
  stop.onclick = () => {
    stop.disabled = true
    running = false
    status.value = 'Stopping…'
    clearTimeout(timer)
    timer = setTimeout(() => finish('Forced stop'), 5000)
    worker.postMessage('stop')
  }
  worker.onerror = () => finish('Worker failed')
  worker.onmessage = ({ data }) => {
    if (data.type === 'closed') finish(data.error || 'Stopped')
    if (data.type === 'ready' && !closed && !stop.disabled) {
      clearTimeout(timer)
      running = true
      status.value = 'Running'
    }
  }
  canvas.onclick = (event) => {
    if (!running) return
    const box = canvas.getBoundingClientRect()
    if (!box.width || !box.height) return
    const clamp = (n: number) => Math.max(0, Math.min(1, n))
    canvas.focus()
    worker.postMessage({
      x: clamp((event.clientX - box.left) / box.width),
      y: clamp((event.clientY - box.top) / box.height),
    })
  }
  canvas.onkeydown = (event) => {
    if (
      !running ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      !/^(?:Space|Arrow(?:Up|Down|Left|Right)|Digit[0-7])$/.test(event.code)
    )
      return
    event.preventDefault()
    if (!event.repeat) worker.postMessage(event.code)
  }
  try {
    const display = canvas.transferControlToOffscreen()
    worker.postMessage(display, [display])
  } catch {
    finish('This browser needs OffscreenCanvas.')
  }
}
