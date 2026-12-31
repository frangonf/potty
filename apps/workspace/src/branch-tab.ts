// Transfer each capability only to the isolated tab this click opened.
export function connectPreview(
  site: string,
  signal: AbortSignal,
  onReady: (requests: MessagePort, control: MessagePort) => void,
) {
  if (signal.aborted) return false
  const tab = window.open(site + '/__potty/', '_blank')
  if (!tab) return false
  // Until the handshake completes there is no control port to send Stop on.
  const dismiss = () => tab.close()
  signal.addEventListener('abort', dismiss, { once: true })
  function connect(event: MessageEvent) {
    if (
      event.source !== tab ||
      event.origin !== site ||
      (event.data !== 'potty-ready' && event.data !== 'potty-busy')
    )
      return
    window.removeEventListener('message', connect)
    signal.removeEventListener('abort', dismiss)
    if (event.data === 'potty-busy') return
    const requests = new MessageChannel()
    const control = new MessageChannel()
    tab!.postMessage('potty-ports', site, [requests.port2, control.port2])
    onReady(requests.port1, control.port1)
  }
  window.addEventListener('message', connect, { signal })
  return true
}
