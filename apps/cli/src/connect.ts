import { randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import {
  createServer,
  request,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'
import { parseArgs } from 'node:util'
import {
  maxUpload,
  maxActive,
  maxLifetime,
  idle,
  chunkSize,
  eventHeaders,
  portNumber,
  requestHeaders,
  socketPath,
  trustedOrigin,
  query,
  reply,
  slots,
  type Invitation,
  type Query,
} from '../../../packages/network/src/connect-wire.ts'

type Settings = { port: number; origin: string; ttl?: number } & (
  | { mode: 'connect'; clientOrigin: string; wsPath?: string }
  | { mode: 'share'; allowWrites?: boolean; wsPath?: never }
)

type Pending = {
  controller: AbortController
  response: ServerResponse
  upload?: Uint8Array
  busy: boolean
}

const loopback = '127.0.0.1'
const random = () => randomBytes(32).toString('base64url')

function matches(input: string | undefined, expected: string) {
  return (
    input !== undefined &&
    input.length === expected.length &&
    timingSafeEqual(
      Buffer.from(input, 'latin1'),
      Buffer.from(expected, 'latin1'),
    )
  )
}

function finish(res: ServerResponse, status: number) {
  if (res.destroyed || res.writableEnded) return
  if (res.headersSent) return res.destroy()
  res.writeHead(status)
  res.end()
}

async function read(req: IncomingMessage, limit: number) {
  const size = req.headers['content-length']
  if (size && Number(size) > limit) throw Error('Oversized upload')
  let length = 0
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    length += chunk.length
    if (length > limit) throw Error('Oversized upload')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, length)
}

function metadata(req: IncomingMessage) {
  const input = req.headers['x-potty-http']
  if (typeof input !== 'string') throw Error('Missing HTTP metadata')
  return JSON.parse(decodeURIComponent(input))
}

async function write(
  res: ServerResponse,
  bytes: Uint8Array,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  if (!res.write(bytes)) await once(res, 'drain', { signal })
}

function protect(
  req: IncomingMessage,
  res: ServerResponse,
  origin: string,
  port: number,
  publicAPI: boolean,
) {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
  res.setHeader('X-Content-Type-Options', 'nosniff')
  if (
    req.headers.host !== loopback + ':' + port ||
    req.headers.origin !== origin
  ) {
    finish(res, 403)
    return false
  }
  res.setHeader('Access-Control-Allow-Origin', origin)
  res.setHeader('Vary', 'Origin')
  if (req.method === 'OPTIONS') {
    res.setHeader(
      'Access-Control-Allow-Methods',
      publicAPI ? 'GET, HEAD, PUT, POST, PATCH, DELETE' : 'POST',
    )
    res.setHeader(
      'Access-Control-Allow-Headers',
      publicAPI
        ? 'Content-Type, X-Potty-Key'
        : 'Authorization, X-Potty-HTTP, Content-Type',
    )
    finish(res, 204)
    return false
  }
  if (!publicAPI) res.setHeader('Access-Control-Expose-Headers', 'X-Potty-HTTP')
  return true
}

async function bind(server: Server, port: number) {
  server.maxConnections = 16
  server.headersTimeout = 10000
  server.requestTimeout = idle
  server.setTimeout(idle, (socket) => socket.destroy())
  server.listen(port, loopback)
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address !== 'object')
    throw Error('Expected a loopback listener')
  return address.port
}

// Only the CLI supplies the numeric destination. node:http does not follow
// redirects, negotiate proxy settings or import cookies from a browser.
async function forward(
  port: number,
  message: Query,
  upload: Uint8Array,
  res: ServerResponse,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const { method, path } = message
  if (upload.length && ['GET', 'HEAD'].includes(method))
    throw Error('Unexpected request body')
  const upstream = request({
    host: loopback,
    port,
    path,
    method,
    signal,
    agent: false,
    headers: {
      ...requestHeaders(message),
      ...(upload.length ? { 'content-length': upload.length } : {}),
    },
  })
  upstream.setTimeout(idle, () =>
    upstream.destroy(Error('Local service timed out')),
  )
  const response = once(upstream, 'response')
  upstream.end(upload)
  const [incoming] = (await response) as [IncomingMessage]
  try {
    const meta = reply({
      status: incoming.statusCode!,
      type: incoming.headers['content-type'] ?? '',
    })
    res.setHeader('X-Potty-HTTP', encodeURIComponent(JSON.stringify(meta)))
    res.setHeader('Content-Type', 'application/octet-stream')
    res.flushHeaders()
    for await (const part of incoming)
      for (let i = 0; i < part.length; i += chunkSize)
        await write(res, part.subarray(i, i + chunkSize), signal)
    res.end()
  } finally {
    incoming.destroy()
  }
}

/** One foreground, one-use native helper. No project, shell or profile access. */
export async function startConnection(settings: Settings) {
  const { mode, origin, ttl = 900 } = settings
  if (mode !== 'connect' && mode !== 'share')
    throw Error('Unknown service direction')
  const clientOrigin =
    mode === 'connect' ? trustedOrigin(settings.clientOrigin, true) : undefined
  const allowWrites = mode === 'connect' || settings.allowWrites === true
  const wsPath =
    settings.wsPath === undefined ? undefined : socketPath(settings.wsPath)
  if (wsPath && mode !== 'connect') throw Error('WebSockets require connect')
  const acceptSockets =
    wsPath && (await import('./connect-ws.ts')).acceptSockets
  trustedOrigin(origin)
  let port = portNumber(settings.port, mode === 'connect')
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > maxLifetime)
    throw Error('Expected a lifetime of 1 through 3600 seconds')
  const ticket = random()
  const token = random()
  const clientKey = mode === 'connect' ? random() : undefined
  const control = createServer()
  const frontend = mode === 'connect' ? createServer() : undefined
  const servers = [control, ...(frontend ? [frontend] : [])]
  let controlPort: number
  try {
    if (frontend) port = await bind(frontend, port)
    controlPort = await bind(control, 0)
    if (mode === 'share' && controlPort === port)
      throw Error('Local service unavailable')
  } catch (error) {
    for (const server of servers) server.close()
    throw error
  }
  const expiresAt = Date.now() + ttl * 1000
  const invitation: Invitation = {
    mode,
    origin,
    port,
    clientOrigin,
    wsPath,
    allowWrites,
    expiresAt,
    ticket,
    controlPort,
    proof: random(),
  }
  const code =
    (wsPath ? 'potty2.' : 'potty1.') +
    Buffer.from(JSON.stringify(invitation)).toString('base64url')
  const prefix = wsPath ? '/potty/2/' : '/potty/1/'
  const stopped = Promise.withResolvers<void>()
  const pending = new Map<number, Pending>()
  const local = new Set<AbortController>()
  const frontendSlots = slots(maxActive)
  const localSlots = slots(maxActive)
  let sequence = 0
  let paired: ServerResponse | undefined
  let closed = false
  const socket =
    acceptSockets && wsPath
      ? acceptSockets(frontend!, {
          path: wsPath,
          origin: clientOrigin!,
          host: loopback + ':' + port,
          authorized: (req) =>
            !!paired &&
            !closed &&
            Date.now() < expiresAt &&
            matches(req.headers['x-potty-key']?.toString(), clientKey!),
          notify,
          read,
        })
      : undefined
  const expiry = setTimeout(close, ttl * 1000)
  const heartbeat = setInterval(() => {
    if (paired) notify()
  }, 10000)

  function close() {
    if (closed) return
    closed = true
    clearTimeout(expiry)
    clearInterval(heartbeat)
    socket?.close()
    for (const task of pending.values()) task.controller.abort()
    pending.clear()
    for (const task of local) task.abort()
    local.clear()
    for (const server of servers) {
      server.close()
      server.closeAllConnections()
    }
    stopped.resolve()
  }

  function notify(message?: object) {
    if (!paired || closed) return
    if (
      paired.destroyed ||
      paired.writableLength > (socket ? 2 * chunkSize : chunkSize)
    )
      return close()
    paired.write((message ? JSON.stringify(message) : '') + '\n')
  }

  async function connect(req: IncomingMessage, res: ServerResponse) {
    if (!protect(req, res, clientOrigin!, port, true)) return
    if (!matches(req.headers['x-potty-key']?.toString(), clientKey!)) {
      res.removeHeader('Access-Control-Allow-Origin')
      return finish(res, 403)
    }
    if (!paired || closed || Date.now() >= expiresAt) return finish(res, 410)
    const message = query(
      {
        path: req.url!,
        method: req.method!,
        type: req.headers['content-type'] ?? '',
        ...eventHeaders(
          req.method,
          req.headers.accept,
          req.headers['last-event-id'],
        ),
      },
      true,
    )
    const controller = new AbortController()
    const abort = () => controller.abort()
    res.once('close', abort)
    let leave: () => void
    try {
      leave = await frontendSlots.take(controller.signal)
    } catch {
      return finish(res, 429)
    }
    if (controller.signal.aborted) return leave()
    const id = ++sequence
    const task: Pending = {
      response: res,
      controller,
      busy: false,
    }
    pending.set(id, task)
    res.once('close', () => {
      if (pending.delete(id)) notify({ id, cancel: true })
      // The page must hear about this request before the next one starts.
      leave()
    })
    if (closed || Date.now() >= expiresAt) return finish(res, 410)
    const upload = await read(req, maxUpload)
    if (closed || controller.signal.aborted) return
    if (['GET', 'HEAD'].includes(message.method)) {
      if (upload.length) return finish(res, 400)
    } else task.upload = upload
    notify({ id, request: message })
  }

  async function receive(
    path: string,
    req: IncomingMessage,
    res: ServerResponse,
  ) {
    const matched = /^([1-9][0-9]*)\/(upload|reply|data|end|error)$/.exec(path)
    if (!matched) return finish(res, 404)
    const id = Number(matched[1])
    const action = matched[2]
    const task = pending.get(id)
    // A disconnected frontend removes its request before the browser
    // necessarily sees the cancellation notice. Reject stale data, but
    // acknowledge the subsequent authenticated, empty failure notification
    // so the browser does not revoke unrelated requests on this grant.
    if (!task && id <= sequence && action === 'error') {
      await read(req, 0)
      return finish(res, 204)
    }
    if (!task || task.busy) return finish(res, 409)
    const { response, controller } = task
    task.busy = true
    try {
      const bytes = await read(req, action === 'data' ? chunkSize : 0)
      controller.signal.throwIfAborted()
      if (action === 'upload' && task.upload) {
        res.end(task.upload)
        task.upload = undefined
        return
      }
      if (action === 'reply' && !response.headersSent && !task.upload) {
        const { status, type } = reply(metadata(req))
        if (type) response.setHeader('Content-Type', type)
        response.writeHead(status)
        response.flushHeaders()
      } else if (action === 'data' && response.headersSent) {
        await write(response, bytes, controller.signal)
      } else if (action === 'end' && response.headersSent) {
        pending.delete(id)
        notify({ id, done: true })
        response.end()
      } else if (action === 'error') finish(response, 502)
      else throw Error('Invalid response order')
      finish(res, 204)
    } catch {
      finish(response, 502)
      finish(res, 400)
    } finally {
      task.busy = false
    }
  }

  async function route(req: IncomingMessage, res: ServerResponse) {
    if (!protect(req, res, origin, controlPort, false)) return
    if (
      closed ||
      Date.now() >= expiresAt ||
      req.method !== 'POST' ||
      !req.url?.startsWith(prefix)
    )
      return finish(res, 403)
    const path = req.url.slice(prefix.length)
    const auth = req.headers.authorization
    if (!paired && path === 'pair' && matches(auth, 'Bearer ' + ticket)) {
      paired = res
      res.once('close', close)
      res.setHeader('Content-Type', 'application/x-ndjson')
      notify({ code, token })
      return
    }
    if (!paired || !matches(auth, 'Bearer ' + token)) return finish(res, 403)
    if (socket && path.startsWith('ws/'))
      return finish(res, await socket.receive(path, req))
    if (mode === 'connect') return receive(path, req, res)
    if (path !== 'local') return finish(res, 404)
    const message = query(metadata(req), allowWrites)
    const task = new AbortController()
    local.add(task)
    res.once('close', () => task.abort())
    let leave: (() => void) | undefined
    try {
      // The page queues its own requests. A cancelled one frees its slot there
      // first, so the next can arrive here before the cancellation does.
      leave = await localSlots.take(task.signal, 2000)
    } catch {
      local.delete(task)
      return finish(res, 429)
    }
    try {
      const upload = await read(req, maxUpload)
      await forward(port, message, upload, res, task.signal)
    } catch {
      finish(res, 502)
    } finally {
      leave()
      local.delete(task)
    }
  }

  frontend?.on(
    'request',
    (req, res) => void connect(req, res).catch(() => finish(res, 400)),
  )
  control.on(
    'request',
    (req, res) => void route(req, res).catch(() => finish(res, 400)),
  )
  for (const server of servers) server.on('error', close)
  return { code, clientKey, port, expiresAt, closed: stopped.promise, close }
}

export async function connectCommand(
  mode: 'connect' | 'share',
  args: string[],
): Promise<void> {
  const usage =
    'potty ' +
    mode +
    ' --origin POTTY_ORIGIN --port PORT ' +
    (mode === 'connect'
      ? '--client-origin FRONTEND_ORIGIN [--ws-path /api/specific]'
      : '[--allow-writes]') +
    ' [--ttl SECONDS]'
  const { values } = parseArgs({
    args,
    options: {
      origin: { type: 'string' },
      port: { type: 'string' },
      ttl: { type: 'string' },
      'client-origin': { type: 'string' },
      'ws-path': { type: 'string', multiple: true },
      'allow-writes': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (values.help) return console.log(usage)
  if (
    !values.origin ||
    !values.port ||
    !/^[1-9][0-9]*$/.test(values.port) ||
    (values.ttl !== undefined && !/^[1-9][0-9]*$/.test(values.ttl)) ||
    (values['ws-path'] &&
      (mode !== 'connect' || values['ws-path'].length !== 1)) ||
    (mode === 'connect'
      ? !values['client-origin'] || values['allow-writes']
      : values['client-origin'] !== undefined)
  )
    throw Error(usage)
  const common = {
    origin: values.origin,
    port: Number(values.port),
    ttl: values.ttl ? Number(values.ttl) : undefined,
  }
  const link = await startConnection(
    mode === 'connect'
      ? {
          ...common,
          mode,
          clientOrigin: values['client-origin']!,
          wsPath: values['ws-path']?.[0],
        }
      : { ...common, mode, allowWrites: values['allow-writes'] },
  )
  process.once('SIGINT', link.close)
  process.once('SIGTERM', link.close)
  try {
    console.error(
      mode === 'connect'
        ? 'Guest service for ' +
            values['client-origin'] +
            ' via http://127.0.0.1:' +
            link.port
        : 'Expose http://127.0.0.1:' +
            link.port +
            (values['allow-writes']
              ? ' including writes'
              : ' for GET and HEAD'),
    )
    console.error(
      'Expires ' +
        new Date(link.expiresAt).toISOString() +
        '. Ctrl+C revokes access.',
    )
    if (values['ws-path'])
      console.error(
        'Also grants writable WebSocket access to ' + values['ws-path'][0],
      )
    console.error(
      'Paste this secret only in the trusted Potty page at ' + values.origin,
    )
    console.error(link.code)
    if (link.clientKey)
      console.error('Local frontend only. X-Potty-Key: ' + link.clientKey)
    await link.closed
  } finally {
    process.off('SIGINT', link.close)
    process.off('SIGTERM', link.close)
    link.close()
  }
}
