// One repository per service. The TLS proxy authenticates the reviewer and
// replaces Authorization with its own read key. The publisher uses a different key.
import { timingSafeEqual } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import {
  sweepPrivate,
  MAX_BYTES,
  publishReview,
  readPrivate,
  removeReview,
  REPOSITORY,
  trustedOrigin,
} from './store.ts'

type Settings = {
  directory: string
  origin: string
  repository: string
  readKey: string
  publishKey: string
}

function authorized(request: IncomingMessage, key: string) {
  const expected = Buffer.from('Bearer ' + key)
  const got = Buffer.from(request.headers.authorization ?? '')
  return got.length === expected.length && timingSafeEqual(got, expected)
}

async function receive(request: IncomingMessage) {
  const size = Number(request.headers['content-length'])
  if (
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > MAX_BYTES ||
    request.headers['content-type'] !== 'application/octet-stream' ||
    request.headers['content-encoding']
  )
    throw Error('Invalid upload')
  const bytes = Buffer.alloc(size)
  let length = 0
  for await (const chunk of request) {
    bytes.set(chunk, length)
    length += chunk.length
  }
  if (length !== size) throw Error('Incomplete upload')
  return bytes
}

// Match the browser's own download limit. A slow reader cannot keep a slot.
const TRANSFER_MS = 90_000

export function reviewServer(
  { directory, origin, repository, readKey, publishKey }: Settings,
  now = Date.now,
) {
  trustedOrigin(origin)
  if (
    !directory ||
    !REPOSITORY.test(repository) ||
    readKey === publishKey ||
    ![readKey, publishKey].every((key) => /^[a-f0-9]{64}$/.test(key))
  )
    throw Error(
      'Expected a dedicated directory, repository and two distinct 32-byte hex keys',
    )
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  let active = 0
  return createServer(
    { requestTimeout: 60_000, headersTimeout: 10_000 },
    async (request, response) => {
      response.setHeader('Cache-Control', 'private, no-store')
      response.setHeader('X-Content-Type-Options', 'nosniff')
      response.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
      response.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; frame-ancestors 'none'; sandbox",
      )
      const route = /^\/reviews\/([a-f0-9]{64})(?:\.(json|bin))?$/.exec(
        request.url ?? '',
      )
      const id = route?.[1]
      const format = route?.[2]
      const read = request.method === 'GET'
      if (
        !id ||
        (read
          ? !format
          : format || !['PUT', 'DELETE'].includes(request.method ?? ''))
      )
        return response.writeHead(404).end()
      const source = request.headers.origin
      const site = request.headers['sec-fetch-site']
      if (
        (source !== undefined && source !== origin) ||
        (site !== undefined && site !== 'same-origin') ||
        !authorized(request, read ? readKey : publishKey)
      )
        return response.writeHead(403).end()
      // Metadata is at most 2 KiB. Only whole artifacts and changes need a slot.
      if (format !== 'json') {
        if (active >= 2)
          return response.writeHead(503, { 'Retry-After': '5' }).end()
        active++
        const deadline = setTimeout(() => response.destroy(), TRANSFER_MS)
        response.once('close', () => {
          clearTimeout(deadline)
          active--
        })
      }
      try {
        if (read && format) {
          const bytes = readPrivate(directory, repository, id, format, now())
          response.setHeader(
            'Content-Type',
            format === 'json' ? 'application/json' : 'application/octet-stream',
          )
          response.setHeader('Content-Disposition', 'attachment')
          return response.end(bytes)
        }
        if (request.method === 'DELETE') {
          const removed = removeReview(
            directory,
            id,
            repository,
            Number(request.headers['x-potty-pr']),
            'private',
          )
          return response.writeHead(removed ? 204 : 404).end()
        }
        const bytes = await receive(request)
        publishReview(
          directory,
          bytes,
          {
            repository,
            pr: Number(request.headers['x-potty-pr']),
            sha: String(request.headers['x-potty-sha']),
            expiresAt: Number(request.headers['x-potty-expires']),
            visibility: 'private',
          },
          id,
        )
        response.writeHead(201).end()
      } catch {
        if (request.method === 'DELETE')
          return response.writeHead(503, { 'Retry-After': '5' }).end()
        response.writeHead(request.method === 'PUT' ? 400 : 404).end()
      }
    },
  )
}

if (import.meta.main) {
  const {
    POTTY_STORE: directory,
    POTTY_ORIGIN: origin,
    POTTY_REPOSITORY: repository,
    POTTY_READ_KEY: readKey,
    POTTY_PUBLISH_KEY: publishKey,
  } = process.env
  if (!directory || !repository || !origin || !readKey || !publishKey)
    throw Error('Missing private service settings. See docs/review-ci.md')
  const server = reviewServer({
    directory,
    origin,
    repository,
    readKey,
    publishKey,
  })
  let sweeping = false
  const sweep = async () => {
    if (sweeping) return
    sweeping = true
    const { errors } = await sweepPrivate(directory, repository)
    sweeping = false
    if (errors) console.error('Private review cleanup errors', errors)
  }
  void sweep()
  const timer = setInterval(sweep, 60_000).unref()
  server.on('close', () => clearInterval(timer))
  server.listen(Number(process.env.PORT ?? 8791), '127.0.0.1')
}
