import {
  fetchOver,
  type ByteDuplex,
  type GuestConnect,
  type NetBackend,
} from 'unkernel/web'

// The receiver has no guest or host fetch fallback. Use the same single-peer
// backend as the Iroh guest demo, including its limit on pending dials.
export function peerConnector(backend: NetBackend, port: number): GuestConnect {
  return async (destination, { signal }) => {
    if (destination !== port) throw Error('Wrong preview port')
    const [host] = await backend.lookup('peer.potty.test')
    if (!host) throw Error('Preview peer unavailable')
    signal?.throwIfAborted()
    const ready = Promise.withResolvers<ByteDuplex>()
    let drain: PromiseWithResolvers<void> | undefined
    let inbox: ReadableStreamDefaultController<Uint8Array> | undefined
    let closed = false
    function stop(error = Error('Preview connection closed')) {
      if (closed) return
      closed = true
      signal?.removeEventListener('abort', abort)
      socket.destroy()
      inbox?.error(error)
      ready.reject(error)
      drain?.reject(error)
    }
    const abort = () => stop()
    const socket = backend.connect(
      { host, port },
      {
        onConnect() {
          const readable = new ReadableStream<Uint8Array>({
            start(c) {
              inbox = c
            },
            pull: () => socket.resume(),
            cancel: abort,
          })
          const writable = new WritableStream<Uint8Array>({
            start(controller) {
              // An early reply can reach EOF while a write awaits drain.
              // The sink's abort callback would wait for that write to finish.
              controller.signal.addEventListener('abort', abort)
            },
            async write(bytes) {
              // fetchOver may supply the entire body in a single write.
              for (let i = 0; i < bytes.length; i += 65536) {
                if (closed) throw Error('Preview connection closed')
                drain = Promise.withResolvers<void>()
                socket.write(bytes.subarray(i, i + 65536))
                await drain.promise
              }
            },
            close: () => socket.end(),
          })
          ready.resolve({ readable, writable })
        },
        onData(bytes) {
          inbox!.enqueue(bytes)
          if (!inbox!.desiredSize) socket.pause()
        },
        onDrain: () => drain?.resolve(),
        onEnd: () => inbox!.close(),
        onClose: (error) => stop(error ?? undefined),
      },
    )
    signal?.addEventListener('abort', abort, { once: true })
    return ready.promise
  }
}

export function peerHttp(backend: NetBackend, port: number) {
  const connect = peerConnector(backend, port)
  return async (path: string, init: RequestInit) => {
    if (!path.startsWith('/')) throw Error('Invalid preview path')
    const headers = new Headers(init.headers)
    headers.delete('host')
    return fetchOver(connect, 'http://localhost:' + port + path, {
      ...init,
      headers,
    })
  }
}
