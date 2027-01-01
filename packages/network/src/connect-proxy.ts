import {
  request,
  Server,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import { proxySocket } from './connect-proxy-ws.ts'
import {
  eventHeaders,
  idle,
  portNumber,
  query,
  requestHeaders,
  secret,
  socketPath,
  trustedOrigin,
} from './connect-wire.ts'

export interface DevProxyOptions {
  /** The trusted local frontend's exact origin, matching --client-origin. */
  origin: string
  /** The potty connect listener, on IPv4 loopback only. */
  port: number
  /** The local frontend secret. Never expose it to browser JavaScript. */
  key: string
  /** Exact GET paths for same-origin EventSource, which cannot set a custom marker. */
  eventSourcePaths?: readonly string[]
  /** Opt in to ordinary browser fetch on specific method/path pairs. No query strings. */
  sameOriginRoutes?: readonly {
    method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
    path: string
  }[]
}

function exactPath(path: string, origin: string) {
  return (
    typeof path === 'string' &&
    path.length <= 2048 &&
    /^\/api\/[a-zA-Z0-9._/-]+$/.test(path) &&
    !path.includes('//') &&
    new URL(path, origin).pathname === path
  )
}

/** A trusted Node dev server can mount this before its static assets and CORS middleware. */
export function createDevProxy({
  origin,
  port,
  key,
  eventSourcePaths = [],
  sameOriginRoutes = [],
}: DevProxyOptions): (
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
) => void {
  trustedOrigin(origin, true)
  portNumber(port)
  if (!secret(key)) throw Error('Expected the local frontend key')
  const host = new URL(origin).host
  const streams = new Set<string>()
  if (!Array.isArray(eventSourcePaths) || eventSourcePaths.length > 32)
    throw Error('Expected up to 32 EventSource paths')
  for (const path of eventSourcePaths) {
    if (!exactPath(path, origin))
      throw Error('Expected an exact EventSource path under /api/')
    streams.add(path)
  }
  const routes = new Set<string>()
  if (!Array.isArray(sameOriginRoutes) || sameOriginRoutes.length > 32)
    throw Error('Expected up to 32 same-origin API routes')
  for (const { method, path } of sameOriginRoutes) {
    query({ method, path, type: '' }, true)
    const route = method + ' ' + path
    if (!exactPath(path, origin) || path.endsWith('/') || routes.has(route))
      throw Error('Expected a unique method and exact path under /api/')
    routes.add(route)
  }
  return (req, res, next) => {
    const path = req.url ?? '/'
    if (!/^\/api(?:[/?]|$)/.test(path)) return next()
    const fail = (status: number) => {
      if (res.destroyed || res.writableEnded) return
      if (res.headersSent) return res.destroy()
      res.writeHead(status)
      res.end()
    }
    const site = req.headers['sec-fetch-site']
    const marker = req.headers['x-potty-proxy']
    const mode = req.headers['sec-fetch-mode']
    const stream =
      req.headers.accept?.trim().toLowerCase() === 'text/event-stream'
    // Both exceptions require Fetch Metadata. Preserve EventSource's
    // separate opt-in and require an explicit Origin on all writes.
    const unmarked =
      marker === undefined &&
      site === 'same-origin' &&
      req.headers['sec-fetch-dest'] === 'empty' &&
      (stream
        ? mode === 'cors' && req.method === 'GET' && streams.has(path)
        : (mode === 'cors' || mode === 'same-origin') &&
          routes.has(req.method + ' ' + path) &&
          (req.method === 'GET' ||
            req.method === 'HEAD' ||
            req.headers.origin === origin))
    if (
      req.headers.host !== host ||
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(
        req.socket.remoteAddress ?? '',
      ) ||
      (marker !== '1' && !unmarked) ||
      (site !== undefined && site !== 'same-origin') ||
      (req.headers.origin !== origin &&
        !(req.headers.origin === undefined && site === 'same-origin'))
    )
      return fail(403)
    try {
      const message = query(
        {
          path,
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
      const url = new URL(path, origin)
      if (!/^\/api(?:\/|$)/.test(url.pathname)) return fail(400)
      // Node omits framing by default for DELETE. The helper would then read
      // the body as another request and drop the connection.
      const upload =
        req.headers['transfer-encoding'] !== undefined ||
        Number(req.headers['content-length'] ?? 0) > 0
      const upstream = request({
        host: '127.0.0.1',
        port,
        method: message.method,
        path,
        agent: false,
        headers: {
          origin,
          'X-Potty-Key': key,
          ...requestHeaders(message),
          ...(upload ? { 'Transfer-Encoding': 'chunked' } : {}),
        },
      })
      const stop = () => upstream.destroy()
      req.once('error', stop)
      res.once('close', stop)
      upstream.setTimeout(idle, stop)
      upstream.once('error', () => fail(502))
      upstream.once('response', (answer) => {
        answer.once('error', () => fail(502))
        if (res.destroyed) return answer.destroy()
        const content = answer.headers['content-type']
          ?.split(';')[0]
          ?.trim()
          .toLowerCase()
        // The guest is untrusted. Do not serve its HTML, scripts or cookies
        // with the frontend's authority, even if the request was approved.
        res.writeHead(answer.statusCode!, {
          'Content-Type':
            content &&
            ['application/json', 'text/event-stream', 'text/plain'].includes(
              content,
            )
              ? content
              : 'application/octet-stream',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Resource-Policy': 'same-origin',
        })
        // A producer may wait for a separate client action before its first
        // event. The frontend must see the headers even while the body is idle.
        res.flushHeaders()
        answer.pipe(res)
      })
      req.pipe(upstream)
    } catch {
      fail(400)
    }
  }
}

// Use only Vite's public structural hooks. The Node package has no Vite
// dependency and can still be used with another development server.
type ViteHost = {
  config: {
    server: {
      host?: string | boolean
      port?: number
      strictPort?: boolean
      cors?: unknown
      https?: unknown
      middlewareMode?: unknown
      proxy?: unknown
      allowedHosts?: unknown
      origin?: string
      headers?: unknown
    }
    env?: unknown
    define?: unknown
  }
  middlewares: { use(handler: ReturnType<typeof createDevProxy>): unknown }
  httpServer: {
    address(): string | { address: string; port: number } | null
  } | null
}

export interface ViteReviewPlugin {
  name: 'potty-review-proxy'
  apply: 'serve'
  enforce: 'pre'
  config(): {
    server: { host: '127.0.0.1'; port: number; strictPort: true; cors: false }
  }
  configureServer(server: ViteHost): void
  closeBundle(): void
}

export interface ViteReviewOptions extends DevProxyOptions {
  /** One writable WebSocket path also approved by the helper and trusted page. */
  wsPath?: string
}

/** Mount on a dedicated, strictly bound IPv4 loopback Vite dev server only. */
export function viteReviewProxy(options: ViteReviewOptions): ViteReviewPlugin {
  const proxy = createDevProxy(options)
  const { origin, key, port: helperPort } = options
  const path =
    options.wsPath === undefined ? undefined : socketPath(options.wsPath)
  let release: (() => void) | undefined
  const host = '127.0.0.1'
  const port = portNumber(Number(new URL(origin).port))
  if (origin !== 'http://' + host + ':' + port || port === options.port)
    throw Error('Use a distinct http://127.0.0.1:PORT origin for Vite')
  return {
    name: 'potty-review-proxy',
    apply: 'serve',
    enforce: 'pre',
    config() {
      return { server: { host, port, strictPort: true, cors: false } }
    },
    closeBundle() {
      release?.()
      release = undefined
    },
    configureServer({ config, httpServer, middlewares }: ViteHost) {
      const { server } = config
      if (
        !httpServer ||
        server.host !== host ||
        server.port !== port ||
        !server.strictPort ||
        server.cors !== false ||
        server.https ||
        server.middlewareMode ||
        server.proxy ||
        server.allowedHosts === true ||
        (server.origin !== undefined && server.origin !== origin) ||
        Object.keys(server.headers ?? {}).some((name) =>
          /^access-control-/i.test(name),
        )
      )
        throw Error(
          'Expected a strict loopback Vite server without CORS, TLS or another proxy',
        )
      if (
        JSON.stringify([config.env, config.define, server.headers]).includes(
          key,
        )
      )
        throw Error('Remove the review key from public Vite configuration')
      if (path) {
        if (!(httpServer instanceof Server) || release)
          throw Error('Expected one dedicated HTTP Vite listener')
        release = proxySocket(httpServer, origin, helperPort, key, path)
      }
      middlewares.use((req, res, next) => {
        const bound = httpServer.address()
        if (
          !bound ||
          typeof bound === 'string' ||
          bound.address !== host ||
          bound.port !== port
        )
          return res.writeHead(403).end()
        proxy(req, res, next)
      })
    },
  }
}
