// RFC 6455 over Unkernel's raw *guest* loopback socket. Never instantiate
// a host WebSocket, accept a client-selected authority or forward cookies.
import type { GuestSocket } from 'unkernel/web'

export const maxSocketMessage = 1024 * 1024
const encoder = new TextEncoder()
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const binaryText = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
type Socket = Pick<GuestSocket, 'readable' | 'writable' | 'close'>
type Guest = {
  connect(port: number, opts: { signal: AbortSignal }): Promise<Socket>
}

export function socketProtocols(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 16 &&
    value.every(
      (item) =>
        typeof item === 'string' &&
        /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(item),
    ) &&
    value.length === new Set(value).size
  )
}

function check(valid: unknown): asserts valid {
  if (!valid) throw Error('Invalid guest WebSocket exchange')
}

// Reads may split a frame anywhere or include bytes of the next frame.
function input(socket: Socket, signal: AbortSignal) {
  const reader = socket.readable.getReader()
  let chunk: Uint8Array = new Uint8Array()
  let offset = 0
  return async (count: number) => {
    const bytes = new Uint8Array(count)
    let written = 0
    while (written < count) {
      signal.throwIfAborted()
      if (offset === chunk.length) {
        const { done, value } = await reader.read()
        check(!done)
        chunk = value
        offset = 0
      }
      const amount = Math.min(count - written, chunk.length - offset)
      bytes.set(chunk.subarray(offset, offset + amount), written)
      written += amount
      offset += amount
    }
    return bytes
  }
}
type Read = ReturnType<typeof input>

async function handshake(
  read: Read,
  writer: WritableStreamDefaultWriter<Uint8Array>,
  port: number,
  path: string,
  protocols: string[],
  signal: AbortSignal,
) {
  const nonce = binaryText(crypto.getRandomValues(new Uint8Array(16)))
  const expected = binaryText(
    new Uint8Array(
      await crypto.subtle.digest(
        'SHA-1',
        encoder.encode(nonce + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'),
      ),
    ),
  )
  const request = [
    'GET ' + path + ' HTTP/1.1',
    'Host: localhost:' + port,
    'Origin: http://localhost:' + port,
    'Connection: Upgrade',
    'Upgrade: websocket',
    'Sec-WebSocket-Version: 13',
    'Sec-WebSocket-Key: ' + nonce,
  ]
  if (protocols.length)
    request.push('Sec-WebSocket-Protocol: ' + protocols.join(', '))
  signal.throwIfAborted()
  await writer.write(encoder.encode(request.join('\r\n') + '\r\n\r\n'))
  let header = ''
  while (!header.endsWith('\r\n\r\n')) {
    check(header.length < 16384)
    header += String.fromCharCode((await read(1))[0]!)
  }
  const lines = header.slice(0, -4).split('\r\n')
  check(/^HTTP\/1\.1 101(?: |$)/.test(lines.shift()!))
  const headers = new Headers()
  for (const line of lines) {
    const colon = line.indexOf(':')
    check(colon > 0)
    headers.append(line.slice(0, colon), line.slice(colon + 1))
  }
  const protocol = headers.get('sec-websocket-protocol') ?? ''
  check(
    headers.get('upgrade')?.toLowerCase() === 'websocket' &&
      headers
        .get('connection')
        ?.toLowerCase()
        .split(/\s*,\s*/)
        .includes('upgrade') &&
      headers.get('sec-websocket-accept') === expected &&
      !headers.has('sec-websocket-extensions') &&
      (protocols.length
        ? protocols.includes(protocol)
        : !headers.has('sec-websocket-protocol')),
  )
  return protocol
}

// Browser-to-server frames always have a fresh mask, including pong/close.
function frame(op: number, body: Uint8Array) {
  const size = body.length
  const head = size < 126 ? 2 : size <= 65535 ? 4 : 10
  const data = new Uint8Array(head + 4 + size)
  data[0] = 128 | op
  data[1] = 128 | (head === 2 ? size : head === 4 ? 126 : 127)
  if (head === 4) new DataView(data.buffer).setUint16(2, size)
  if (head === 10) new DataView(data.buffer).setUint32(6, size)
  const mask = crypto.getRandomValues(data.subarray(head, head + 4))
  for (let i = 0; i < size; i++) data[head + 4 + i] = body[i]! ^ mask[i % 4]!
  return data
}

async function readFrame(read: Read, remaining: number) {
  const header = await read(2)
  const first = header[0]!,
    second = header[1]!
  const op = first & 15,
    final = !!(first & 128)
  check(!(first & 112) && !(second & 128) && [0, 1, 2, 8, 9, 10].includes(op))
  if (op >= 8) check(final && second <= 125)
  let length = second
  if (second === 126) {
    length = new DataView((await read(2)).buffer).getUint16(0)
    check(length >= 126)
  } else if (second === 127) {
    const extended = new DataView((await read(8)).buffer)
    length = extended.getUint32(4)
    check(extended.getUint32(0) === 0 && length > 65535)
  }
  if (op < 8) check(length <= remaining)
  return { op, final, body: await read(length) }
}

function clientClose(code: number, reason: string) {
  check(
    Number.isInteger(code) && (code === 1000 || (code >= 3000 && code <= 4999)),
  )
  check(typeof reason === 'string' && reason.length <= 123)
  const text = encoder.encode(reason)
  check(text.length <= 123)
  const body = new Uint8Array(2 + text.length)
  new DataView(body.buffer).setUint16(0, code)
  body.set(text, 2)
  return body
}

function serverClose(body: Uint8Array) {
  if (!body.length) return { code: 1005, reason: '' }
  check(body.length >= 2)
  const code = (body[0]! << 8) | body[1]!
  check(
    (code >= 1000 && code <= 1014 && ![1004, 1005, 1006].includes(code)) ||
      (code >= 3000 && code <= 4999),
  )
  return { code, reason: utf8.decode(body.subarray(2)) }
}

/** The owner selects the port and revokes the whole connection on reset.
 * One message in each direction can await an acknowledgement at a time. */
export function serveWebSocket(
  vm: Guest,
  port: number,
  path: string,
  protocols: string[],
  channel: MessagePort,
  signal: AbortSignal,
): Promise<void> {
  const complete = Promise.withResolvers<void>()
  const stop = new AbortController()
  let socket: Socket | undefined
  let writer: WritableStreamDefaultWriter<Uint8Array> | undefined
  let opened = false,
    closing = false,
    writing = false
  let acknowledge: (() => void) | undefined
  let deadline = setTimeout(fail, 15000)
  function finish(data: unknown) {
    if (stop.signal.aborted) return
    clearTimeout(deadline)
    stop.abort()
    signal.removeEventListener('abort', fail)
    channel.onmessage = null
    channel.onmessageerror = null
    channel.removeEventListener('close', fail)
    acknowledge?.()
    channel.postMessage(data)
    channel.close()
    void socket?.close().catch(() => {})
    complete.resolve()
  }
  function fail() {
    finish({ type: 'error' })
  }
  async function send(op: number, body: Uint8Array) {
    const timeout = setTimeout(fail, 15000)
    try {
      await writer!.write(frame(op, body))
      stop.signal.throwIfAborted()
    } finally {
      clearTimeout(timeout)
    }
  }
  async function fromPage(message: {
    type: string
    data?: unknown
    code: number
    reason: string
  }) {
    if (message.type === 'abort') return fail()
    if (message.type === 'ack') {
      check(acknowledge)
      acknowledge()
      acknowledge = undefined
      return
    }
    // A page message can cross a close that the guest already sent.
    if (closing) return
    check(opened && !writing)
    if (message.type === 'close') {
      closing = true
      deadline = setTimeout(fail, 5000)
      return send(8, clientClose(message.code, message.reason))
    }
    check(message.type === 'data')
    const data = message.data
    const text = typeof data === 'string'
    check(
      text
        ? data.length <= maxSocketMessage
        : data instanceof ArrayBuffer && data.byteLength <= maxSocketMessage,
    )
    const bytes = text
      ? encoder.encode(data)
      : new Uint8Array(data as ArrayBuffer)
    check(bytes.length <= maxSocketMessage)
    writing = true
    await send(text ? 1 : 2, bytes)
    writing = false
    channel.postMessage({ type: 'ack' })
  }
  async function connect() {
    check(
      Number.isInteger(port) &&
        port >= 1024 &&
        port <= 65535 &&
        typeof path === 'string' &&
        path.length <= 8192 &&
        /^\/[!-~]*$/.test(path) &&
        !path.startsWith('//') &&
        !/[#\\]/.test(path) &&
        socketProtocols(protocols),
    )
    socket = await vm.connect(port, { signal: stop.signal })
    if (stop.signal.aborted) return socket.close()
    const read = input(socket, stop.signal)
    writer = socket.writable.getWriter()
    const protocol = await handshake(
      read,
      writer,
      port,
      path,
      protocols,
      stop.signal,
    )
    stop.signal.throwIfAborted()
    clearTimeout(deadline)
    opened = true
    channel.postMessage({ type: 'open', protocol })
    let opcode = 0,
      fragments = 0
    let data = new ArrayBuffer(0, { maxByteLength: maxSocketMessage })
    while (!stop.signal.aborted) {
      const { op, final, body } = await readFrame(
        read,
        maxSocketMessage - data.byteLength,
      )
      stop.signal.throwIfAborted()
      if (op === 8) {
        const info = serverClose(body)
        if (!closing) {
          closing = true
          await send(8, body)
        }
        return finish({ type: 'close', ...info, wasClean: true })
      }
      if (op === 9) {
        await send(10, body)
        continue
      }
      if (op === 10 || closing) continue
      check((opcode === 0 ? op !== 0 : op === 0) && ++fragments <= 256)
      if (op) opcode = op
      const offset = data.byteLength
      data.resize(offset + body.length)
      new Uint8Array(data).set(body, offset)
      if (!final) continue
      // Browser TextDecoder rejects resizable buffers, even through views.
      const payload = data.transferToFixedLength()
      const message = opcode === 1 ? utf8.decode(payload) : payload
      data = new ArrayBuffer(0, { maxByteLength: maxSocketMessage })
      opcode = fragments = 0
      const received = Promise.withResolvers<void>()
      acknowledge = received.resolve
      channel.postMessage(
        { type: 'data', data: message },
        typeof message === 'string' ? [] : [message],
      )
      const timeout = setTimeout(fail, 30000)
      await received.promise
      clearTimeout(timeout)
    }
  }
  if (signal.aborted) {
    fail()
    return complete.promise
  }
  signal.addEventListener('abort', fail, { once: true })
  channel.addEventListener('close', fail)
  channel.onmessageerror = fail
  channel.onmessage = ({ data }) => {
    void fromPage(data).catch(fail)
  }
  void connect().catch(fail)
  return complete.promise
}
