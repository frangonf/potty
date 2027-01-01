// Navigation receives this trusted loader. Its subsequent request has
// a concrete service worker client ID that the frame owner can check.
async function display() {
  if (window === window.parent)
    throw Error('Open the application through its workspace.')
  const response = await fetch(location.href, {
    signal: AbortSignal.timeout(30000),
    credentials: 'omit',
    headers: { accept: 'text/html' },
  })
  if (response.headers.get('x-potty-transport-error') === '1')
    throw Error('Application connection unavailable')
  // Resolve relative URLs in the document against its final address.
  if (response.redirected)
    history.replaceState(null, '', response.url + location.hash)
  const mime = response.headers.get('content-type')?.split(';')[0]
  let text = ''
  if (response.body) {
    // Limit only the entry document. Subsequent requests can stream.
    const decoder = new TextDecoder()
    let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.byteLength
      if (bytes > 4 * 1024 * 1024) throw Error('Entry document too large')
      text += decoder.decode(chunk, { stream: true })
    }
    text += decoder.decode()
  }
  // document.open removes event listeners. Install this after opening
  // the document and before any application code gets control.
  if (mime === 'text/html') document.open()
  const worker = navigator.serviceWorker.controller
  if (worker) {
    const leave = worker.postMessage.bind(worker, 'leave')
    window.addEventListener('pagehide', () => leave(), { once: true })
  }
  if (mime === 'text/html') {
    // Preserve the document's CSP and origin. The owner is detached
    // from its opener before it accepts application scripts.
    document.write(
      '<!doctype html><script src="/__potty/ws.js"></script>' +
        text.replace(/^\s*<!doctype html>/i, ''),
    )
    document.close()
  } else {
    const code = document.createElement('pre')
    code.textContent = text
    document.body.replaceChildren(code)
  }
  parent.postMessage('loaded', location.origin)
}
display().catch(() => {
  document.body.textContent = 'This application could not be loaded.'
  parent.postMessage('failed', location.origin)
})
export {}
