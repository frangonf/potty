import { createServer } from 'node:http'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { hostname, userInfo } from 'node:os'
import { basename } from 'node:path'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { encodeFrame, type Frame } from './frames.ts'
import wire from '../../../packages/protocol/src/wire.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type {
  Request,
  ShellProfile,
} from '../../../packages/protocol/src/index.ts'
import type {
  Connection,
  HostEvent,
  Manager,
} from '../../../packages/sidecar/src/types.ts'

type Respond = (code: number, payload?: object) => void

type Address = {
  port?: number
  appOrigin?: string
  allowTasks?: boolean
  attachOnly?: boolean
  sessionId?: string
}

const safe = (text: string) => text.replace(/[\x00-\x1f\x7f-\x9f]/g, '')

/** One browser attachment. */
type Stream = {
  session: Connection
  observe?: boolean
  detach: () => Promise<void>
  next: (res: ServerResponse, respond: Respond, base?: number) => void
}

const read = (file: string) =>
  readFileSync(new URL(file, import.meta.url), 'utf8')
function assets() {
  const core = read('../../packages/client-core/terminal.cjs')
  const files = new Map([
    ['/', ['text/html', read('index.html')]],
    ['/app.css', ['text/css', read('app.css')]],
  ])
  for (const name of ['app', 'client', 'element', 'frames'])
    files.set('/' + name + '.mjs', ['text/javascript', read(name + '.mjs')])
  files.set('/core.mjs', [
    'text/javascript',
    'const module={exports:{}}\n' + core + '\nexport {mountTerminal}',
  ])
  return files
}
const allowed = new Set([
  'input',
  'paste',
  'key',
  'mouse',
  'focus',
  'scroll',
  'resize',
  'rename',
  'kill',
])

function validate(
  data: unknown,
  keys: string[],
): asserts data is Record<string, unknown> {
  if (!wire.isRecord(data) || Object.keys(data).some((k) => !keys.includes(k)))
    throw new Error('Invalid request')
}

async function body(req: IncomingMessage): Promise<unknown> {
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > wire.MAX_REQUEST_BYTES) {
      req.resume()
      throw new RangeError('Request too large')
    }
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString())
}

export function validateGateway(options: Address) {
  const {
    port = 0,
    appOrigin,
    allowTasks = false,
    attachOnly = false,
    sessionId,
  } = options
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw Error('Invalid loopback port')
  if (appOrigin !== undefined) {
    const url = new URL(appOrigin)
    if (
      url.origin !== appOrigin ||
      !(
        url.protocol === 'https:' ||
        (url.protocol === 'http:' &&
          ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
      )
    )
      throw Error('Expected an exact HTTPS or localhost origin')
  }
  if (sessionId !== undefined)
    wire.validateRequest({ type: 'attach', sessionId })
  if ((attachOnly || sessionId !== undefined) && allowTasks)
    throw Error('Attach-only gateway cannot launch tasks')
}

export async function serveWeb(
  manager: Manager,
  options: Address & {
    root: string
    profile: ShellProfile
    host?: string
    account?: string
  },
) {
  const {
    root,
    profile,
    appOrigin,
    port = 0,
    allowTasks = false,
    attachOnly = false,
    sessionId: pinnedSessionId,
    host = hostname(),
    account = userInfo().username,
  } = options
  validateGateway({
    appOrigin,
    port,
    allowTasks,
    attachOnly,
    sessionId: pinnedSessionId,
  })
  const recovery = attachOnly || pinnedSessionId !== undefined
  const executionHost = safe(host)
  const executionAccount = safe(account)
  const token = randomBytes(32).toString('base64url')
  const auth = Buffer.from('Bearer ' + token)
  const files = assets()

  const streams: Map<string, Stream> = new Map()
  let origin = '',
    authority = ''
  const server = createServer(
    { requestTimeout: 10000, headersTimeout: 5000 },
    async (req, res) => {
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
      )

      const json: Respond = function (code, payload = {}) {
        res.writeHead(code, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(payload))
      }
      if (req.headers.host !== authority) return json(403)
      if (req.method === 'GET') {
        const asset = files.get(req.url ?? '')
        if (!asset) return json(404)
        res.writeHead(200, { 'Content-Type': asset[0] + '; charset=utf-8' })
        return res.end(asset[1])
      }
      const trustedApp = !!appOrigin && req.headers.origin === appOrigin
      if (trustedApp) {
        res.setHeader('Access-Control-Allow-Origin', appOrigin)
        res.setHeader('Vary', 'Origin')
        if (
          req.method === 'OPTIONS' &&
          req.headers['access-control-request-method'] === 'POST'
        ) {
          res.setHeader('Access-Control-Allow-Methods', 'POST')
          res.setHeader(
            'Access-Control-Allow-Headers',
            'authorization,content-type',
          )
          res.writeHead(204)
          return res.end()
        }
      }
      const supplied = Buffer.from(req.headers.authorization || '')
      if (
        req.method !== 'POST' ||
        (!trustedApp && req.headers.origin !== origin) ||
        supplied.length !== auth.length ||
        !timingSafeEqual(auth, supplied) ||
        req.headers['content-type'] !== 'application/json'
      )
        return json(403)
      try {
        const data = await body(req)
        if (req.url === '/list') {
          validate(data, [])
          const info = await manager.overview()
          const visible = pinnedSessionId
            ? info.sessions.filter((s) => s.id === pinnedSessionId)
            : info.sessions
          const sessions = visible.map(
            ({
              id,
              name,
              pid,
              attached,
              observers,
              cols,
              rows,
              task,
              started,
            }) => ({
              id,
              task,
              started,
              name,
              pid,
              attached,
              observers,
              cols,
              rows,
            }),
          )
          return json(200, {
            sessions,
            history: pinnedSessionId ? [] : info.history,
            sessionLimit: info.sessionLimit,
            project: basename(root) || '/',
            mode: profile.mode,
            host: executionHost,
            account: executionAccount,
            ...(manager.runId ? { managerId: manager.runId } : {}),
            ...(recovery ? { attachOnly: true } : {}),
            ...(pinnedSessionId ? { pinnedSessionId } : {}),
          })
        }
        if (req.url === '/transcript') {
          if (!allowTasks) return json(403)
          validate(data, ['sessionId'])
          const request = { type: 'transcript', sessionId: data.sessionId }
          wire.validateRequest(request)
          const transcript = await manager.transcript(request.sessionId)
          return json(200, { sessionId: data.sessionId, transcript })
        }
        if (req.url === '/open') {
          validate(data, [
            'sessionId',
            'observe',
            'name',
            'managerId',
            ...(allowTasks ? ['argv', 'capture'] : []),
          ])
          if (data.managerId !== undefined) {
            if (
              typeof data.managerId !== 'string' ||
              !data.managerId ||
              data.managerId.length > 128 ||
              /[\x00-\x1f\x7f]/.test(data.managerId)
            )
              return json(400, { message: 'Invalid manager launch identity' })
            if (!manager.runId || data.managerId !== manager.runId)
              return json(409, {
                message: 'Sidecar changed. Reconnect and list sessions again.',
              })
          }
          if (recovery) {
            if (data.sessionId === undefined)
              return json(400, {
                message: 'Attach-only gateway requires an existing session ID',
              })
            if (pinnedSessionId && data.sessionId !== pinnedSessionId)
              return json(403, {
                message: 'Session not allowed on this gateway',
              })
          }
          if (
            data.sessionId !== undefined &&
            (data.name !== undefined || data.argv !== undefined)
          )
            return json(400)
          if (data.argv !== undefined) wire.validateArgv(data.argv)
          if (
            data.capture !== undefined &&
            (data.capture !== true || !data.argv)
          )
            return json(400)
          if (data.name !== undefined && typeof data.name !== 'string')
            return json(400)
          if (
            data.sessionId !== undefined &&
            typeof data.sessionId !== 'string'
          )
            return json(400)
          if (data.name !== undefined)
            wire.validateRequest({ type: 'rename', name: data.name })
          if (data.sessionId !== undefined)
            wire.validateRequest({ type: 'attach', sessionId: data.sessionId })
          if (
            data.observe !== undefined &&
            (typeof data.observe !== 'boolean' || !data.sessionId)
          )
            return json(400)
          if (streams.size >= 6) return json(429)
          const id = randomUUID()
          // WebKit can buffer the tail of a streaming response indefinitely.
          // Keep one current screen per channel and complete each pending read.

          let session: Connection | undefined

          let ready: HostEvent | undefined

          let waiting: Respond | null | undefined
          let previous: Frame | undefined
          let acknowledged: number | undefined

          let expiry: NodeJS.Timeout | undefined

          let heartbeat: NodeJS.Timeout | undefined

          const pending: Map<string, HostEvent> = new Map()

          function receive(event: HostEvent) {
            if (event.type === 'ready') {
              ready = event
              return
            }
            if (event.type === 'detached') return
            if (event.type === 'closed') {
              if (pending.has('exit') || pending.has('error')) return
              event = { type: 'error', message: 'Session closed' }
            }
            pending.set(event.type, event)
            flush()
          }
          function flush(recover?: Frame) {
            if (!waiting) return
            const respond = waiting
            waiting = null
            clearTimeout(heartbeat)
            const final = pending.has('exit') || pending.has('error')
            const batch = [...pending.values()].map((event) => {
              if (event.type !== 'snapshot') return event
              // Diff only at delivery. Coalesced screens never become bases.
              const base = previous
              previous = acknowledged === undefined ? undefined : event
              return !final && base && acknowledged === base.sequence
                ? encodeFrame(base, event)
                : event
            })
            // The browser stops reading at an exit or error.
            if (recover) batch.unshift(recover)
            pending.clear()
            respond(200, batch)
            if (final) void detach()
            else expire()
          }
          function expire() {
            clearTimeout(expiry)
            expiry = setTimeout(() => void detach(), 30000)
            expiry.unref()
          }
          async function detach() {
            if (!streams.delete(id)) return
            clearTimeout(expiry)
            clearTimeout(heartbeat)
            waiting?.(200, [])
            waiting = null
            await session?.detach()
          }

          const next: Stream['next'] = function (res, respond, base) {
            if (waiting) return respond(409)
            clearTimeout(expiry)
            acknowledged = base
            // A client that lost its base can recover even on an idle shell.
            const recover =
              previous &&
              base !== undefined &&
              base !== previous.sequence &&
              !pending.has('snapshot')
                ? previous
                : undefined
            waiting = respond
            res.once('close', () => {
              if (!res.writableFinished && waiting === respond) void detach()
            })
            if (pending.size || recover) flush(recover)
            else heartbeat = setTimeout(flush, 10000)
          }
          const connection = await manager.open(
            receive,
            data.sessionId,
            profile,
            {
              observe: data.observe,
              argv: data.argv,
              capture: data.capture,
              name: data.name,
            },
          )
          session = connection
          if (res.destroyed) return void connection.detach()
          streams.set(id, {
            session: connection,
            observe: data.observe,
            detach,
            next,
          })
          expire()
          return json(200, { id, ready, frames: 'rows-v1' })
        }
        if (['/send', '/detach', '/next'].includes(req.url ?? '')) {
          validate(
            data,
            req.url === '/send'
              ? ['id', 'events']
              : req.url === '/next'
                ? ['id', 'base']
                : ['id'],
          )
          if (typeof data.id !== 'string') return json(404)
          const channel = streams.get(data.id)
          if (!channel) return json(404)
          if (req.url === '/next') {
            const base = data.base
            if (
              base !== undefined &&
              (typeof base !== 'number' ||
                !Number.isSafeInteger(base) ||
                base < 0)
            )
              return json(400)
            return channel.next(res, json, base)
          }
          if (req.url === '/detach') {
            await channel.detach()
            return json(200)
          }
          if (channel.observe) return json(403)
          if (!Array.isArray(data.events) || data.events.length > 128)
            return json(400)
          const input: unknown[] = data.events
          const events: Request[] = []
          for (const event of input) {
            wire.validateRequest(event)
            if (!allowed.has(event.type)) return json(400)
            events.push(event)
          }
          for (const event of events) channel.session.send(event)
          return json(200)
        }
        json(404)
      } catch (error) {
        if (res.headersSent) return res.destroy()
        json(error instanceof RangeError ? 413 : 400, {
          message:
            error instanceof SyntaxError ? 'Invalid JSON' : error.message,
        })
      }
    },
  )
  server.maxConnections = 24
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  authority = '127.0.0.1:' + (server.address() as AddressInfo).port
  origin = 'http://' + authority
  return {
    url: origin + '/#' + token,
    async close() {
      const done = new Promise((resolve) => server.close(resolve))
      server.closeAllConnections()
      await Promise.all([...streams.values()].map(({ detach }) => detach()))
      await done
    },
  }
}
