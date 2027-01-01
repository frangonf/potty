import {
  chunkSize,
  hasBody,
  maxUpload,
  query,
  reply,
  requestInfo,
  bodyBytes,
} from '../../network/src/connect-wire.ts'
import { Request as LocalRequest } from './preview-upload-request.ts'

type Input = () => Promise<Uint8Array | null>
type Output = (bytes: Uint8Array) => Promise<void>
const maxMetadata = 8192

export function frame(bytes: Uint8Array) {
  const result = new Uint8Array(4 + bytes.length)
  new DataView(result.buffer).setUint32(0, bytes.length)
  result.set(bytes, 4)
  return result
}

// One QUIC read can contain part of a field, or several complete frames.
export function frameReader(read: Input) {
  let pending: Uint8Array = new Uint8Array(0)
  async function exact(count: number) {
    const bytes = new Uint8Array(count)
    let at = 0
    while (at < count) {
      if (!pending.length) {
        const part = await read()
        if (!part?.length || part.length > chunkSize)
          throw Error('Peer closed or sent invalid bytes')
        pending = part
      }
      const n = Math.min(count - at, pending.length)
      bytes.set(pending.subarray(0, n), at)
      at += n
      pending = pending.subarray(n)
    }
    return bytes
  }
  return async (limit: number) => {
    const length = new DataView((await exact(4)).buffer).getUint32(0)
    if (length > limit) throw Error('Peer frame too large')
    return exact(length)
  }
}

function metadata(value: object) {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  if (bytes.length > maxMetadata) throw Error('Peer metadata too large')
  return frame(bytes)
}
function decode(value: Uint8Array) {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(value))
}

// A separate paired stream confirms the sender's policy before displaying
// the app, then reports disconnect even when the app is idle. No HTTP request
// or guest data is involved. Both endpoints rate-limit their own pulses.
type Access = 'observe' | 'interactive'

function delay(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, 5000)
    function abort() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', abort, { once: true })
  })
}

async function pulse(
  read: ReturnType<typeof frameReader>,
  write: Output,
  signal: AbortSignal,
  first: boolean,
): Promise<never> {
  const marker = frame(Uint8Array.of(1))
  async function check() {
    if ((await read(1))[0] !== 1) throw Error('Peer monitor ended')
  }
  signal.throwIfAborted()
  if (first) await write(marker)
  for (;;) {
    signal.throwIfAborted()
    await Promise.all([check(), delay(signal)])
    signal.throwIfAborted()
    await write(marker)
  }
}

export async function monitorGrant(
  socket: { read: Input; write: Output },
  ceiling: Access,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const read = frameReader(socket.read)
  await socket.write(metadata({ version: 2, operation: 'watch' }))
  const message = decode(await read(128))
  signal.throwIfAborted()
  if (
    message?.version !== 2 ||
    !['observe', 'interactive'].includes(message.access) ||
    Object.keys(message).length !== 2
  )
    throw Error('Invalid live peer grant')
  const access: Access =
    ceiling === 'interactive' && message.access === 'interactive'
      ? 'interactive'
      : 'observe'
  return {
    access,
    closed: pulse(read, (bytes) => socket.write(bytes), signal, true),
  }
}

// This is an application protocol over a paired stream, never a TCP proxy.
// One request, one response. The receiver must credit each body frame.
export async function publishResponse(
  socket: { read: Input; write: Output; end: () => Promise<void> },
  controller: AbortController,
  access: 'observe' | 'interactive',
  serve: (request: Request) => Promise<Response>,
  watch?: () => void,
) {
  const { signal } = controller
  const read = frameReader(() => socket.read())
  const info = decode(await read(maxMetadata))
  if (
    info?.version === 2 &&
    info.operation === 'watch' &&
    watch &&
    Object.keys(info).length === 2
  ) {
    signal.throwIfAborted()
    watch()
    await socket.write(metadata({ version: 2, access }))
    return pulse(read, (bytes) => socket.write(bytes), signal, false)
  }
  if (info?.version !== 1) throw Error('Unknown peer protocol')
  const { method, path, type } = query(info, access === 'interactive')
  const body = await read(maxUpload)
  if (body.length && (method === 'GET' || method === 'HEAD'))
    throw Error('Unexpected request body')
  // Continue watching for disconnect while an API or stream stalls.
  function credit() {
    return read(1)
      .then((bytes) => {
        if (bytes[0] !== 1) throw Error('Invalid peer credit')
      })
      .catch(() => controller.abort())
  }
  let pull = credit()
  signal.throwIfAborted()
  const response = await serve(
    new LocalRequest('http://localhost' + path, {
      method,
      body: body.length ? body : undefined,
      headers: type ? { 'content-type': type } : {},
      signal,
      credentials: 'omit',
      redirect: 'error',
    }),
  )
  const reader = response.body?.getReader()
  const cancel = () => void reader?.cancel().catch(() => {})
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    const result = reply({
      status: response.status,
      type: response.headers.get('content-type') ?? '',
    })
    await socket.write(metadata(result))
    if (hasBody(method, result.status)) {
      let chunk: Uint8Array | undefined
      for (;;) {
        await pull
        signal.throwIfAborted()
        pull = credit()
        if (!chunk?.length && reader) {
          do {
            const part = await reader.read()
            signal.throwIfAborted()
            chunk = part.done ? undefined : part.value
          } while (chunk && !chunk.length)
        }
        if (!chunk?.length) {
          await socket.write(frame(new Uint8Array()))
          break
        }
        await socket.write(frame(chunk.subarray(0, chunkSize)))
        chunk = chunk.subarray(chunkSize)
      }
    }
    await socket.end()
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
  }
}

export async function receiveResponse(
  request: Request,
  open: () => Promise<{ read: Input; write: Output }>,
  signal: AbortSignal,
  stop: () => void,
) {
  const info = requestInfo(request, true)
  const body = await bodyBytes(request.body, signal)
  signal.throwIfAborted()
  const socket = await open()
  signal.throwIfAborted()
  const read = frameReader(socket.read)
  await socket.write(metadata({ version: 1, ...info }))
  const upload = frame(body ?? new Uint8Array())
  for (let i = 0; i < upload.length; i += chunkSize)
    await socket.write(upload.subarray(i, i + chunkSize))
  const { status, type } = reply(decode(await read(maxMetadata)))
  signal.throwIfAborted()
  const headers: HeadersInit = type ? { 'content-type': type } : {}
  if (!hasBody(info.method, status)) {
    stop()
    return new Response(null, { status, headers })
  }
  const stream = new ReadableStream<Uint8Array<ArrayBuffer>>(
    {
      start(out) {
        signal.addEventListener('abort', () => out.error(signal.reason), {
          once: true,
        })
      },
      async pull(out) {
        try {
          signal.throwIfAborted()
          await socket.write(frame(Uint8Array.of(1)))
          const chunk = await read(chunkSize)
          signal.throwIfAborted()
          if (!chunk.length) {
            out.close()
            stop()
          } else out.enqueue(chunk)
        } catch (error) {
          out.error(error)
          stop()
        }
      },
      cancel: stop,
    },
    { highWaterMark: 0 },
  )
  return new Response(stream, { status, headers })
}
