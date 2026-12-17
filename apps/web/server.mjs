import { createServer } from 'node:http'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { basename } from 'node:path'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import wire from '../../packages/protocol/wire.cjs'
/** @import { IncomingMessage, ServerResponse } from 'node:http' */
/** @import { AddressInfo } from 'node:net' */
/** @import { ShellProfile } from '../../packages/protocol/src/index.ts' */
/** @import { Connection, HostEvent, Manager } from '../../packages/sidecar/src/types.ts' */
/** @typedef {(code: number, payload?: object) => void} Respond */
/** @typedef {{ port?: number, appOrigin?: string }} Address */
/**
 * One browser attachment.
 * @typedef {object} Stream
 * @property {Connection} session
 * @property {boolean} [observe]
 * @property {() => Promise<void>} detach
 * @property {(res: ServerResponse, respond: Respond) => void} next
 */

const read = (/** @type {string} */ file) =>
  readFileSync(new URL(file, import.meta.url), 'utf8')
function assets() {
  const core = read('../../packages/client-core/terminal.cjs')
  const files = new Map([
    ['/', ['text/html', read('index.html')]],
    ['/app.css', ['text/css', read('app.css')]],
  ])
  for (const name of ['app', 'client', 'element'])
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
/**
 * @param {any} data
 * @param {string[]} keys
 */
function validate(data, keys) {
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    Object.keys(data).some((k) => !keys.includes(k))
  )
    throw new Error('Invalid request')
}
/**
 * @param {IncomingMessage} req
 * @returns {Promise<any>}
 */
async function body(req) {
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
/** @param {Address} address */
export function validateGateway({ port = 0, appOrigin }) {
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
}
/**
 * @param {Manager} manager
 * @param {Address & { root: string, profile: ShellProfile, allowTasks?: boolean }} options
 */
export async function serveWeb(
  manager,
  { root, profile, appOrigin, port = 0, allowTasks = false },
) {
  validateGateway({ appOrigin, port })
  const token = randomBytes(32).toString('base64url')
  const auth = Buffer.from('Bearer ' + token)
  const files = assets()
  /** @type {Map<string, Stream>} */
  const streams = new Map()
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
      /** @type {Respond} */
      function json(code, payload = {}) {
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
          const sessions = info.sessions.map(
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
            history: info.history,
            sessionLimit: info.sessionLimit,
            project: basename(root) || '/',
            mode: profile.mode,
          })
        }
        if (req.url === '/transcript') {
          if (!allowTasks) return json(403)
          validate(data, ['sessionId'])
          wire.validateRequest({
            type: 'transcript',
            sessionId: data.sessionId,
          })
          const transcript = await manager.transcript(data.sessionId)
          return json(200, { sessionId: data.sessionId, transcript })
        }
        if (req.url === '/open') {
          validate(data, [
            'sessionId',
            'observe',
            'name',
            ...(allowTasks ? ['argv', 'capture'] : []),
          ])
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
          /** @type {Connection | undefined} */
          let session
          /** @type {HostEvent | undefined} */
          let ready
          /** @type {Respond | null | undefined} */
          let waiting
          /** @type {NodeJS.Timeout | undefined} */
          let expiry
          /** @type {NodeJS.Timeout | undefined} */
          let heartbeat
          /** @type {Map<string, HostEvent>} */
          const pending = new Map()
          /** @param {HostEvent} event */
          function receive(event) {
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
          function flush() {
            if (!waiting) return
            const respond = waiting
            waiting = null
            clearTimeout(heartbeat)
            const batch = [...pending.values()]
            pending.clear()
            respond(200, batch)
            if (batch.some((m) => m.type === 'error' || m.type === 'exit'))
              void detach()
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
          /** @type {Stream['next']} */
          function next(res, respond) {
            if (waiting) return respond(409)
            clearTimeout(expiry)
            waiting = respond
            res.once('close', () => {
              if (!res.writableFinished && waiting === respond) void detach()
            })
            if (pending.size) flush()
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
          return json(200, { id, ready })
        }
        if (['/send', '/detach', '/next'].includes(req.url ?? '')) {
          validate(data, req.url === '/send' ? ['id', 'events'] : ['id'])
          const channel = streams.get(data.id)
          if (!channel) return json(404)
          if (req.url === '/next') return channel.next(res, json)
          if (req.url === '/detach') {
            await channel.detach()
            return json(200)
          }
          if (channel.observe) return json(403)
          if (!Array.isArray(data.events) || data.events.length > 128)
            return json(400)
          for (const event of data.events) {
            wire.validateRequest(event)
            if (!allowed.has(event.type)) return json(400)
          }
          for (const event of data.events) channel.session.send(event)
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
  authority = '127.0.0.1:' + /** @type {AddressInfo} */ (server.address()).port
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
