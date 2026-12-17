import { requestLimit, responseLimit } from '../network/fetch.mjs'
/** @import { VsockConnection } from 'unkernel/web' */
/** @import { Machine } from './types.ts' */
/** @typedef {(body: Uint8Array<ArrayBuffer>, signal: AbortSignal) => Promise<Response>} Post */

// A single request per vsock. Only the body crosses this boundary. In
// particular, the guest never selects the upstream URL, headers or method.
/** @param {Pick<ReadableStreamDefaultReader<Uint8Array>, 'read'>} reader */
export async function readRequest(reader) {
  const head = new Uint8Array(16384)
  let n = 0,
    offset = 0
  /** @type {Uint8Array<ArrayBuffer> | undefined} */
  let body
  while (true) {
    const { done, value } = await reader.read()
    if (done) throw Error('Short request')
    let i = 0
    while (!body && i < value.length) {
      if (n === head.length) throw Error('Headers too large')
      head[n++] = /** @type {number} */ (value[i++])
      if (
        n < 4 ||
        head[n - 1] !== 10 ||
        head[n - 2] !== 13 ||
        head[n - 3] !== 10 ||
        head[n - 4] !== 13
      )
        continue
      const [line, ...headers] = new TextDecoder()
        .decode(head.subarray(0, n - 4))
        .split('\r\n')
      if (line !== 'POST /v1/responses HTTP/1.1')
        throw Error('Unsupported request')
      let length
      for (const h of headers) {
        const [, field, text] =
          /^([a-z0-9_-]+):[ \t]*([^\r\n\0]*)$/i.exec(h) ?? []
        if (field === undefined || text === undefined)
          throw Error('Invalid header')
        const key = field.toLowerCase()
        if (
          [
            'transfer-encoding',
            'content-encoding',
            'expect',
            'upgrade',
          ].includes(key)
        )
          throw Error('Unsupported encoding')
        if (key !== 'content-length') continue
        if (length !== undefined || !/^[1-9]\d*$/.test(text))
          throw Error('Invalid size')
        length = Number(text)
      }
      if (!length || length > requestLimit) throw Error('Invalid body')
      body = new Uint8Array(length)
    }
    if (body) {
      body.set(value.subarray(i), offset)
      offset += value.length - i
      if (offset === body.length) return body
    }
  }
}

/**
 * @param {VsockConnection} conn
 * @param {Post} post
 */
async function serve(conn, post) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  conn.closed.then(abort)
  const timeout = () => {
    abort()
    conn.reset()
  }
  let timer = setTimeout(timeout, 15000)
  const writer = conn.writable.getWriter()
  let status = 400,
    started = false
  try {
    const body = await readRequest(conn.readable.getReader())
    clearTimeout(timer)
    timer = setTimeout(timeout, 180000)
    status = 502
    const response = await post(body, controller.signal)
    if (!response.ok || !response.body) {
      status = response.status >= 400 ? response.status : 502
      await response.body?.cancel()
      throw Error('Upstream error')
    }
    const type = response.headers.get('content-type')?.split(';')[0] ?? ''
    if (!['application/json', 'text/event-stream'].includes(type)) {
      await response.body.cancel()
      throw Error('Unsupported response')
    }
    started = true
    await writer.write(
      'HTTP/1.1 200 OK\r\nContent-Type: ' +
        type +
        '\r\nConnection: close\r\nTransfer-Encoding: chunked\r\n\r\n',
    )
    let size = 0
    for await (const part of response.body) {
      if (!part.length) continue
      size += part.length
      if (size > responseLimit) throw Error('Response too large')
      await writer.write(part.length.toString(16) + '\r\n')
      await writer.write(part)
      await writer.write('\r\n')
    }
    await writer.write('0\r\n\r\n')
  } catch {
    if (!started && !controller.signal.aborted)
      await writer
        .write(
          'HTTP/1.1 ' +
            status +
            ' Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n',
        )
        .catch(() => {})
  } finally {
    clearTimeout(timer)
    abort()
    conn.close()
  }
}

/**
 * @param {Machine} vm
 * @param {Post} post
 */
export async function startBridge(vm, post) {
  if (!vm.vsock) throw Error('Guest needs a vsock device')
  let active = 0,
    connected = false
  const listener = vm.vsock.listen(6789, (conn) => {
    connected = true
    if (active >= 4) return conn.reset()
    active++
    void serve(conn, post).finally(() => {
      active--
    })
  })
  // Both the bundled image and Alpine ship these two programs. Only guest
  // loopback is enabled. No host TCP port or guest internet route is opened.
  const relay = await vm.spawn(
    'busybox',
    [
      'nc',
      '-lk',
      '-s',
      '127.0.0.1',
      '-p',
      '8123',
      '-e',
      'kwbox',
      'vsock',
      'connect',
      '6789',
    ],
    { pty: false },
  )
  void relay.ended.then(() => listener.close())
  for (let i = 0; i < 10; i++) {
    const check = await vm.exec('busybox', [
      'nc',
      '-z',
      '-w',
      '1',
      '127.0.0.1',
      '8123',
    ])
    if (check.exitCode === 0 && connected) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw Error('Guest needs BusyBox nc and kwbox vsock')
}
