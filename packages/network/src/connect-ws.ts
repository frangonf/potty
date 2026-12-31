// Browser side. Only the trusted host supplies the guest channel. The native
// helper supplies message bytes, never an address, service, path or protocol.
import { chunkSize } from './connect-wire.ts'

type Notice = { id: number; ws: string; data?: unknown }
type Send = (
  path: string,
  signal: AbortSignal,
  bytes?: Uint8Array<ArrayBuffer>,
) => Promise<Response>
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function pairedSocket(
  open: (channel: MessagePort, signal: AbortSignal) => Promise<void>,
  send: Send,
  lifetime: AbortSignal,
) {
  let active: ReturnType<typeof socket> | undefined
  let last = 0
  lifetime.addEventListener('abort', () => active?.stop(), { once: true })

  function socket(id: number) {
    const { port1: channel, port2: guest } = new MessageChannel()
    const owner = new AbortController()
    const { signal } = owner
    let opened = false,
      writing = false,
      reading = false,
      queued = 0
    let queue = Promise.resolve()
    const prefix = 'ws/' + id + '/'
    function stop(action?: 'end' | 'error') {
      if (signal.aborted) return
      active = undefined
      owner.abort()
      channel.close()
      if (action && !lifetime.aborted) {
        const deadline = AbortSignal.any([lifetime, AbortSignal.timeout(15000)])
        void send(prefix + action, deadline).catch(() => {})
      }
    }
    const fail = () => stop('error')
    // At most the handshake, one guest message and one write acknowledgement
    // can be outstanding. Serialize their HTTP requests to preserve ordering.
    function forward(action: string, bytes?: Uint8Array<ArrayBuffer>) {
      if (++queued > 3) return fail()
      queue = queue
        .then(async () => {
          signal.throwIfAborted()
          await send(
            prefix + action,
            AbortSignal.any([signal, AbortSignal.timeout(15000)]),
            bytes,
          )
          queued--
          if (bytes && !signal.aborted) {
            reading = false
            channel.postMessage({ type: 'ack' })
          }
        })
        .catch(fail)
    }
    channel.onmessageerror = fail
    channel.addEventListener('close', fail)
    channel.onmessage = ({ data: message }) => {
      if (signal.aborted) return
      if (!opened) {
        if (message?.type !== 'open' || message.protocol !== '') return fail()
        opened = true
        return forward('ready')
      }
      if (message?.type === 'close') return stop('end')
      if (message?.type === 'ack' && writing) {
        writing = false
        return forward('ack')
      }
      if (message?.type !== 'data' || reading) return fail()
      const data = message.data
      const text = typeof data === 'string'
      if (
        text
          ? data.length > chunkSize
          : !(data instanceof ArrayBuffer) || data.byteLength > chunkSize
      )
        return fail()
      const bytes = text
        ? encoder.encode(data)
        : new Uint8Array(data as ArrayBuffer)
      if (bytes.length > chunkSize) return fail()
      reading = true
      forward(text ? 'text' : 'binary', bytes)
    }
    function receive({ ws, data }: Notice) {
      if (ws === 'stop') return stop()
      if (
        !opened ||
        writing ||
        (ws !== 'text' && ws !== 'binary') ||
        typeof data !== 'string' ||
        data.length > 4 * Math.ceil(chunkSize / 3)
      )
        return fail()
      try {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
        if (bytes.length > chunkSize) return fail()
        writing = true
        channel.postMessage({
          type: 'data',
          data: ws === 'text' ? decoder.decode(bytes) : bytes.buffer,
        })
      } catch {
        fail()
      }
    }
    function start() {
      try {
        void open(guest, signal).catch(fail)
      } catch {
        fail()
      }
    }
    return { start, stop, receive }
  }
  return (notice: Notice) => {
    if (notice.ws === 'open') {
      if (active || notice.id <= last) throw Error('Unexpected WebSocket open')
      last = notice.id
      active = socket(last)
      active.start()
    } else if (active && notice.id === last) active.receive(notice)
    // The local helper can have already sent data when the guest closes.
    // Drop stale frames without touching another socket or HTTP request.
    else if (notice.id > last) throw Error('Unknown WebSocket')
  }
}
