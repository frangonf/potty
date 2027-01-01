// Bundle as a classic script on the disposable preview origin. The owner
// enforces the service grant. This compatibility shim cannot enforce a CSP.
import { maxSocketMessage, socketProtocols } from './review-ws.ts'
import { installUploads } from './preview-upload.ts'

installUploads()

const encoder = new TextEncoder()
type Outgoing = { data: string | ArrayBuffer | Blob; size: number }

class PreviewSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  readonly CONNECTING = 0
  readonly OPEN = 1
  readonly CLOSING = 2
  readonly CLOSED = 3
  readonly url: string
  readonly extensions = ''
  binaryType: BinaryType = 'blob'
  #protocol = ''
  #state = 0
  #bytes = 0
  #port: MessagePort
  #queue: Outgoing[] = []
  #sending = false
  #close?: { type: 'close'; code: number; reason: string }
  #timer: number

  get protocol() {
    return this.#protocol
  }
  get readyState() {
    return this.#state
  }
  get bufferedAmount() {
    return this.#bytes
  }

  onopen: ((e: Event) => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  onclose: ((e: CloseEvent) => void) | null = null
  onerror: ((e: Event) => void) | null = null

  constructor(url: string | URL, protocols: string | string[] = []) {
    super()
    const target = new URL(String(url), location.href)
    if (target.protocol === 'http:') target.protocol = 'ws:'
    if (target.protocol === 'https:') target.protocol = 'wss:'
    const allowed = location.protocol === 'https:' ? 'wss:' : 'ws:'
    if (
      target.protocol !== allowed ||
      target.host !== location.host ||
      target.username ||
      target.password ||
      target.href.includes('#') ||
      target.pathname.startsWith('//') ||
      window.parent === window
    )
      throw new DOMException(
        'Only same-origin preview sockets are available',
        'SecurityError',
      )
    const offered = typeof protocols === 'string' ? [protocols] : protocols
    if (!socketProtocols(offered))
      throw new DOMException('Invalid subprotocols', 'SyntaxError')
    this.url = target.href
    this.addEventListener('open', (e) => this.onopen?.(e))
    this.addEventListener('error', (e) => this.onerror?.(e))
    this.addEventListener('message', (e) => this.onmessage?.(e as MessageEvent))
    this.addEventListener('close', (e) => this.onclose?.(e as CloseEvent))

    const { port1, port2 } = new MessageChannel()
    this.#port = port1
    this.#timer = window.setTimeout(this.#fail, 20000)
    window.addEventListener('pagehide', this.#fail, { once: true })
    port1.onmessageerror = this.#fail
    port1.addEventListener('close', this.#fail)
    port1.onmessage = ({ data }) => {
      if (this.#state === this.CLOSED) return
      switch (data?.type) {
        case 'open':
          if (this.#state !== this.CONNECTING) return this.#fail()
          clearTimeout(this.#timer)
          this.#protocol = data.protocol
          this.#state = this.OPEN
          this.dispatchEvent(new Event('open'))
          return
        case 'data': {
          if (this.#state === this.OPEN) {
            const payload = data.data
            const message =
              typeof payload === 'string' || this.binaryType === 'arraybuffer'
                ? payload
                : new Blob([payload])
            this.dispatchEvent(
              new MessageEvent('message', {
                data: message,
                origin: target.origin,
              }),
            )
          }
          port1.postMessage({ type: 'ack' })
          return
        }
        case 'ack': {
          const sent = this.#queue.shift()
          if (!sent || !this.#sending) return this.#fail()
          this.#bytes -= sent.size
          this.#sending = false
          this.#flush()
          return
        }
        case 'close':
          return this.#finish(data)
        default:
          return this.#fail()
      }
    }
    window.parent.postMessage(
      {
        type: 'potty-websocket',
        path: target.pathname + target.search,
        protocols: offered,
      },
      location.origin,
      [port2],
    )
  }

  send(value: string | ArrayBufferLike | ArrayBufferView | Blob) {
    if (this.#state === this.CONNECTING)
      throw new DOMException('Socket is connecting', 'InvalidStateError')
    if (this.#state !== this.OPEN) return
    let item: Outgoing
    if (typeof value === 'string') {
      if (value.length > maxSocketMessage) return this.#fail()
      item = { data: value, size: encoder.encode(value).length }
    } else if (value instanceof Blob) item = { data: value, size: value.size }
    else {
      if (value.byteLength > maxSocketMessage) return this.#fail()
      const bytes = ArrayBuffer.isView(value)
        ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
        : new Uint8Array(value)
      item = { data: bytes.slice().buffer, size: bytes.length }
    }
    if (
      item.size > maxSocketMessage ||
      this.#queue.length >= 64 ||
      this.#bytes + item.size > 4 * maxSocketMessage
    )
      return this.#fail()
    this.#queue.push(item)
    this.#bytes += item.size
    this.#flush()
  }

  // Keep the message at the head until the guest write completes. This
  // also preserves order if a Blob takes longer to read than a later send.
  #flush() {
    if (this.#sending || this.#state === this.CLOSED) return
    const next = this.#queue[0]
    if (!next) {
      if (this.#close) this.#port.postMessage(this.#close)
      return
    }
    this.#sending = true
    const submit = (data: string | ArrayBuffer) => {
      if (this.#state !== this.CLOSED)
        this.#port.postMessage(
          { type: 'data', data },
          typeof data === 'string' ? [] : [data],
        )
    }
    if (next.data instanceof Blob)
      void next.data.arrayBuffer().then(submit, this.#fail)
    else submit(next.data)
  }

  close(code = 1000, reason = '') {
    if (
      !Number.isInteger(code) ||
      (code !== 1000 && (code < 3000 || code > 4999))
    )
      throw new DOMException('Invalid close code', 'InvalidAccessError')
    if (encoder.encode(reason).length > 123)
      throw new DOMException('Invalid close reason', 'SyntaxError')
    if (this.#state >= this.CLOSING) return
    if (this.#state === this.CONNECTING) return this.#fail()
    this.#state = this.CLOSING
    this.#close = { type: 'close', code, reason }
    this.#timer = window.setTimeout(this.#fail, 15000)
    this.#flush()
  }

  #fail = () => this.#finish({ code: 1006, reason: '', wasClean: false })
  #finish({ code, reason, wasClean }: CloseEventInit) {
    if (this.#state === this.CLOSED) return
    this.#state = this.CLOSED
    clearTimeout(this.#timer)
    window.removeEventListener('pagehide', this.#fail)
    // Closing a MessagePort alone need not notify the other endpoint.
    if (!wasClean) this.#port.postMessage({ type: 'abort' })
    this.#port.close()
    this.#queue = []
    this.#bytes = 0
    if (!wasClean) this.dispatchEvent(new Event('error'))
    this.dispatchEvent(new CloseEvent('close', { code, reason, wasClean }))
  }
}

Object.defineProperty(window, 'WebSocket', {
  value: PreviewSocket,
  writable: false,
  configurable: false,
})
