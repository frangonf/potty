import { timingSafeEqual } from 'node:crypto'
import {
  MAX_BUNDLE_BYTES,
  parseBundle,
} from '../../packages/protocol/src/bundle.ts'

interface Env {
  CASE_TOKEN?: string
  CASES: {
    get(
      key: string,
    ): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>
    put(
      key: string,
      value: string,
      options: { onlyIf: Headers },
    ): Promise<object | null>
  }
}

function authorized(request: Request, token?: string) {
  const header = request.headers.get('Authorization') ?? ''
  if (
    !token ||
    !/^[a-f0-9]{64}$/.test(token) ||
    !/^Bearer [a-f0-9]{64}$/.test(header)
  )
    return false
  const encoder = new TextEncoder()
  return timingSafeEqual(
    encoder.encode(header),
    encoder.encode('Bearer ' + token),
  )
}

function reply(status: number, body?: string) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
  })
  if (status === 401) headers.set('WWW-Authenticate', 'Bearer')
  if (status === 405) headers.set('Allow', 'GET, PUT')
  if (status === 200)
    headers.set(
      'Content-Disposition',
      'attachment; filename="potty-bundle.json"',
    )
  return new Response(body, { status, headers })
}

class TooLarge extends Error {}

// Bound both directions, including chunked uploads and corrupt stored objects.
async function readBundle(
  body: ReadableStream<Uint8Array> | null,
  size: number | undefined,
  id: string,
) {
  if (size !== undefined && size > MAX_BUNDLE_BYTES) throw new TooLarge()
  if (!body) throw Error()
  const reader = body.getReader()
  const bytes = new Uint8Array(MAX_BUNDLE_BYTES)
  let length = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (length + value.byteLength > MAX_BUNDLE_BYTES) {
        void reader.cancel().catch(() => {})
        throw new TooLarge()
      }
      bytes.set(value, length)
      length += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
  if (size !== undefined && size !== length) throw Error()
  const text = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes.subarray(0, length))
  if ((await parseBundle(text)).id !== id) throw Error()
  return text
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!authorized(request, env.CASE_TOKEN)) return reply(401)
    const url = new URL(request.url)
    const id = /^\/cases\/([a-f0-9]{64})$/.exec(url.pathname)?.[1]
    if (url.protocol !== 'https:' || !id || url.search || url.hash)
      return reply(404)
    const key = 'cases/' + id + '.json'
    try {
      if (request.method === 'GET') {
        const stored = await env.CASES.get(key)
        if (!stored) return reply(404)
        return reply(200, await readBundle(stored.body, stored.size, id))
      }
      if (request.method !== 'PUT') return reply(405)
      if (
        request.headers.has('Content-Encoding') ||
        request.headers
          .get('Content-Type')
          ?.split(';')[0]
          ?.trim()
          .toLowerCase() !== 'application/json'
      )
        return reply(415)
      const size = request.headers.get('Content-Length')
      if (size !== null && !/^\d+$/.test(size)) return reply(400)
      let text: string
      try {
        text = await readBundle(
          request.body,
          size === null ? undefined : Number(size),
          id,
        )
      } catch (error) {
        return reply(error instanceof TooLarge ? 413 : 400)
      }
      const created = await env.CASES.put(key, text, {
        onlyIf: new Headers({ 'If-None-Match': '*' }),
      })
      return reply(created ? 201 : 409)
    } catch {
      return reply(502)
    }
  },
}
