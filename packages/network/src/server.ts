/// <reference types="node" preserve="true" />
import { openaiResponses as responses } from './openai.ts'
import { codexArgs as args } from './codex.ts'

import { randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { gateway, networkOptions } from './index.ts'
import { usageObserver } from './usage.ts'
import { requestLimit, responseLimit } from './fetch.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'

import type { GatewayNetwork } from './index.ts'

export const codexArgs: (model: string) => string[] = args
export const openaiResponses: (options: {
  apiKey: string
  model: string
}) => GatewayOptions['upstream'] = responses

export interface GatewayOptions {
  origin: string
  upstream: (
    data: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<Response>
  maxRequests?: number
  timeoutMs?: number
  lifetimeMs?: number
}

// One capability per trusted application session. Only the operator supplies
// the provider. There is deliberately no general URL, CONNECT or CORS handler.

export function createGateway({
  origin,
  upstream,
  maxRequests = 32,
  timeoutMs = 150000,
  lifetimeMs = 1800000,
}: GatewayOptions): {
  network: Required<GatewayNetwork>
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>
  close(): void
  stats(): {
    requests: number
    bytesIn: number
    bytesOut: number
    usageReports: number
    inputTokens: number
    outputTokens: number
    failures: number
    active: number
    closed: boolean
  }
} {
  if (
    new URL(origin).origin !== origin ||
    typeof upstream !== 'function' ||
    ![maxRequests, timeoutMs, lifetimeMs].every(
      (n) => Number.isSafeInteger(n) && n > 0 && n <= 0x7fffffff,
    )
  )
    throw Error('Invalid gateway configuration')
  const host = new URL(origin).host
  const network = networkOptions(
    gateway({ token: randomBytes(32).toString('base64url') }),
    origin,
  ) as Required<GatewayNetwork>
  const expected = Buffer.from('Bearer ' + network.token)

  const active: Set<AbortController> = new Set()
  let closed = false
  const counts = {
    requests: 0,
    bytesIn: 0,
    bytesOut: 0,
    failures: 0,
    usageReports: 0,
    inputTokens: 0,
    outputTokens: 0,
  }
  function close() {
    closed = true
    clearTimeout(expiry)
    for (const controller of active) controller.abort()
  }
  const expiry = setTimeout(close, lifetimeMs).unref()

  async function handle(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    const reject = (status: number) => {
      if (res.destroyed || res.headersSent) res.destroy()
      else res.writeHead(status).end()
    }
    const headers = req.headers
    const key = Buffer.from(headers.authorization || '')
    if (
      closed ||
      req.method !== 'POST' ||
      req.url !== network.endpoint ||
      headers.host !== host ||
      headers.origin !== origin ||
      key.length !== expected.length ||
      !timingSafeEqual(key, expected)
    )
      return reject(403)
    if (
      headers['content-type'] !== 'application/json' ||
      headers['content-encoding']
    )
      return reject(415)
    const length = Number(headers['content-length'])
    if (!Number.isSafeInteger(length) || length < 1 || length > requestLimit)
      return reject(413)
    if (active.size >= 4 || counts.requests >= maxRequests) return reject(429)
    const controller = new AbortController()
    active.add(controller)
    const { signal } = controller
    const cancel = () => controller.abort()
    res.once('close', cancel)
    signal.addEventListener('abort', () => res.destroy(), { once: true })
    const timeout = setTimeout(cancel, timeoutMs)
    let received = false,
      success = false
    try {
      const parts = []
      for await (const part of req) parts.push(part)
      const data = JSON.parse(Buffer.concat(parts).toString('utf8'))
      if (!data || typeof data !== 'object' || Array.isArray(data))
        return reject(400)
      if (signal.aborted) return
      // Recheck after body upload so simultaneous clients cannot overbook.
      if (counts.requests >= maxRequests) return reject(429)
      counts.requests++
      counts.bytesIn += length
      received = true
      const response = await upstream(data, signal)
      const type = response.headers.get('content-type')?.split(';')[0] ?? ''
      if (
        !response.ok ||
        !response.body ||
        !['application/json', 'text/event-stream'].includes(type)
      ) {
        await response.body?.cancel()
        return reject(response.status >= 400 ? response.status : 502)
      }
      res.setHeader('Content-Type', type)
      const observe =
        type === 'text/event-stream' ? usageObserver(counts) : null
      let sent = 0
      for await (const part of response.body) {
        signal.throwIfAborted()
        sent += part.length
        if (sent > responseLimit) throw Error('Response limit exceeded')
        observe?.(part)
        counts.bytesOut += part.length
        if (!res.write(part)) await once(res, 'drain', { signal })
      }
      res.end()
      success = true
    } catch {
      reject(received ? 502 : 400)
    } finally {
      clearTimeout(timeout)
      res.off('close', cancel)
      active.delete(controller)
      if (received && !success) counts.failures++
    }
  }
  return {
    network,
    handle,
    close,
    stats: () => ({ ...counts, active: active.size, closed }),
  }
}
