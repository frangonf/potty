import { fetchRoutes, type NetBackend } from 'unkernel/web'
import { requestService } from './review-http.ts'
import { allowed, prefix } from './review-egress-path.ts'

import type { ReviewEgressEndpoint as Input } from './review-types.ts'
const encoder = new TextEncoder()
const decoder = new TextDecoder('latin1')
const maxHead = 8192

// fetchRoutes strips the original Host and accepts pipelines. Admit a
// single bounded origin-form header per connection, verify the host and
// raw path, then pass only the request line to the pinned HTTP backend.
function requestHead(text: string, host: string, path: string) {
  if (!text.endsWith('\r\n\r\n')) return
  const [first, ...headers] = text.slice(0, -4).split('\r\n')
  const match = /^(GET|HEAD) (\/[!-~]{0,2047}) HTTP\/1\.[01]$/.exec(first!)
  if (!match || !allowed(match[2]!, path)) return
  let found = false
  for (const field of headers) {
    const header = /^([A-Za-z0-9-]+):([\t -~]*)$/.exec(field)
    if (!header) return
    const name = header[1]!.toLowerCase(),
      value = header[2]!.trim()
    if (name === 'host') {
      if (found || (value !== host && value !== host + ':80')) return
      found = true
    }
    if (
      name === 'transfer-encoding' ||
      name === 'upgrade' ||
      (name === 'content-length' && value !== '0')
    )
      return
  }
  if (found) return encoder.encode(first + '\r\nConnection: close\r\n\r\n')
}

function route({ host, path, channel, expiresAt }: Input, revoke: () => void) {
  const life = new AbortController()
  const transport = fetchRoutes(undefined, {
    [host]: async (request) => {
      const url = new URL(request.url)
      const target = url.pathname + url.search
      if (
        Date.now() >= expiresAt ||
        life.signal.aborted ||
        !allowed(target, path)
      )
        return new Response(null, { status: 403 })
      try {
        return await requestService(
          channel,
          new Request('http://localhost' + target, {
            method: request.method,
            signal: request.signal,
            credentials: 'omit',
          }),
          life.signal,
        )
      } catch {
        return new Response(null, { status: 502 })
      }
    },
  })
  const expiry = setTimeout(revoke, expiresAt - Date.now())
  channel.onmessage = revoke
  channel.onmessageerror = revoke
  channel.addEventListener('close', revoke, { once: true })
  const active = new Set<() => void>()
  const connect: NetBackend['connect'] = (address, events) => {
    if (active.size >= 4 || Date.now() >= expiresAt)
      return denied.connect(address, events)
    const timeout = setTimeout(cancel, 30000)
    function remove() {
      clearTimeout(timeout)
      return active.delete(cancel)
    }
    function cancel() {
      if (!remove()) return
      conn.destroy()
      events.onClose(Error('Egress connection refused or closed'))
    }
    const conn = transport.connect(address, {
      onConnect: () => events.onConnect(),
      onData: (bytes) => events.onData(bytes),
      onEnd: () => events.onEnd(),
      onDrain: () => events.onDrain(),
      onClose(error) {
        if (remove()) events.onClose(error)
      },
    })
    active.add(cancel)
    let head = '',
      sent = false
    return {
      write(bytes) {
        if (!active.has(cancel)) return
        if (
          sent ||
          bytes.length + head.length > maxHead ||
          Date.now() >= expiresAt
        )
          return cancel()
        head += decoder.decode(bytes)
        if (!head.includes('\r\n\r\n')) return
        const safe = requestHead(head, host, path)
        if (!safe) return cancel()
        sent = true
        head = ''
        conn.write(safe)
      },
      end: () => conn.end(),
      pause: () => conn.pause(),
      resume: () => conn.resume(),
      buffered: 0,
      destroy() {
        if (remove()) conn.destroy()
      },
    }
  }
  return {
    connect,
    lookup: transport.lookup,
    close() {
      clearTimeout(expiry)
      channel.onmessage = channel.onmessageerror = null
      channel.removeEventListener('close', revoke)
      channel.postMessage('revoke')
      channel.close()
      life.abort()
      for (const cancel of active) cancel()
      transport.close()
    },
  }
}

const denied = fetchRoutes(undefined, {})

/** Only install this empty network device for an explicitly opted-in VM.
 * Each grant has one synthetic address and no fallback network. */
export function createReviewEgress() {
  let current: ReturnType<typeof route> | undefined
  let closed = false
  function revoke() {
    const previous = current
    current = undefined
    previous?.close()
  }
  const backend: NetBackend & { close(): void } = {
    lookup: (name) => (current ?? denied).lookup(name),
    connect: (address, events) => (current ?? denied).connect(address, events),
    close() {
      closed = true
      revoke()
    },
  }
  return {
    backend,
    revoke,
    attach(input: Input) {
      const lifetime = input?.expiresAt - Date.now()
      if (
        closed ||
        current ||
        typeof input?.host !== 'string' ||
        !/^[a-z][a-z0-9-]{0,31}\.egress\.invalid$/.test(input.host) ||
        !prefix(input.path) ||
        !Number.isSafeInteger(input.expiresAt) ||
        lifetime <= 0 ||
        lifetime > 3600000 ||
        !(input.channel instanceof MessagePort)
      )
        throw Error('Expected one active review egress grant')
      const next = route(input, () => {
        if (next === current) revoke()
      })
      current = next
    },
  }
}
