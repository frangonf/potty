import { createServer } from 'node:http'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { basename } from 'node:path'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import wire from '../../packages/protocol/wire.cjs'
import { createOutput } from '../../packages/sidecar/output.mjs'

const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8')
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
function validate(data, keys) {
  if (
    !data ||
    typeof data !== 'object' ||
    Array.isArray(data) ||
    Object.keys(data).some((k) => !keys.includes(k))
  )
    throw new Error('Invalid request')
}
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
export async function serveWeb(manager, { root, profile }) {
  const token = randomBytes(32).toString('base64url')
  const auth = Buffer.from('Bearer ' + token)
  const files = assets(),
    streams = new Map()
  let origin, authority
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
      function json(code, payload = {}) {
        res.writeHead(code, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(payload))
      }
      if (req.headers.host !== authority) return json(403)
      if (req.method === 'GET') {
        const asset = files.get(req.url)
        if (!asset) return json(404)
        res.writeHead(200, { 'Content-Type': asset[0] + '; charset=utf-8' })
        return res.end(asset[1])
      }
      const supplied = Buffer.from(req.headers.authorization || '')
      if (
        req.method !== 'POST' ||
        req.headers.origin !== origin ||
        supplied.length !== auth.length ||
        !timingSafeEqual(auth, supplied) ||
        req.headers['content-type'] !== 'application/json'
      )
        return json(403)
      try {
        const data = await body(req)
        if (req.url === '/list') {
          validate(data, [])
          const sessions = (await manager.list()).map(
            ({ id, name, pid, attached, observers, cols, rows }) => ({
              id,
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
            project: basename(root) || '/',
            mode: profile.mode,
          })
        }
        if (req.url === '/open') {
          validate(data, ['sessionId', 'observe'])
          if (data.sessionId !== undefined)
            wire.validateRequest({ type: 'attach', sessionId: data.sessionId })
          if (
            data.observe !== undefined &&
            (typeof data.observe !== 'boolean' || !data.sessionId)
          )
            return json(400)
          if (streams.size >= 6) return json(429)
          const id = randomUUID()
          const output = createOutput(res)
          let session, ready, latest, ended
          function receive(m) {
            if (m.type === 'ready') {
              ready = m
              return
            }
            if (m.type === 'closed') {
              if (session && !ended) res.end()
              return
            }
            if (m.type === 'detached') return
            if (!session) {
              if (m.type === 'snapshot') latest = m
              else ended = m
              return
            }
            if (m.type === 'snapshot') output.snapshot(m)
            else if (m.type === 'error' || m.type === 'exit') {
              ended = m
              void output.finish(m).then(() => res.end())
            } else output.send(m)
          }
          res.once('close', () => {
            streams.delete(id)
            void session?.detach()
          })
          session = await manager.open(receive, data.sessionId, profile, {
            observe: data.observe,
          })
          if (res.destroyed) return void session.detach()
          streams.set(id, { session, observe: data.observe, res })
          res.writeHead(200, {
            'Content-Type': 'application/x-ndjson',
            'X-Potty-Channel': id,
          })
          output.send(ready)
          if (latest) receive(latest)
          if (ended) receive(ended)
          return
        }
        if (req.url === '/send' || req.url === '/detach') {
          validate(data, req.url === '/send' ? ['id', 'events'] : ['id'])
          const channel = streams.get(data.id)
          if (!channel) return json(404)
          if (req.url === '/detach') {
            streams.delete(data.id)
            await channel.session.detach()
            channel.res.end()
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
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  authority = '127.0.0.1:' + server.address().port
  origin = 'http://' + authority
  return {
    url: origin + '/#' + token,
    async close() {
      const done = new Promise((resolve) => server.close(resolve))
      server.closeAllConnections()
      await Promise.all(
        [...streams.values()].map(({ session }) => session.detach()),
      )
      await done
    },
  }
}
