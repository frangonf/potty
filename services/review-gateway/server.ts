import { randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import { readFileSync } from 'node:fs'
import { readPrivate } from '../reviews/store.ts'
import {
  pairPrivateService,
  type PrivateServiceOptions,
} from '../../packages/network/src/connect-private.ts'
import {
  query,
  reply,
  secret,
  slots,
  hasBody,
} from '../../packages/network/src/connect-wire.ts'
import { reviewer, validatePolicy, within, type Rule } from './policy.ts'
import { forward, type PublicTarget, type Overlay } from './upstream.ts'
import { prepareInternet, type InternetLookup } from './internet.ts'

type Settings = {
  policy: unknown
  proxyKey: string
  /** Read an authoritative, current review expiry. Missing reviews must fail closed. */
  expires: (review: string) => number
  netbird?: PrivateServiceOptions['client']
  overlay?: Overlay
  https?: (target: PublicTarget, input: Request) => Promise<Response>
  /** Explicitly enabled only on a dedicated egress gateway. */
  internet?: { config: unknown; lookup?: InternetLookup }
  audit?: (event: {
    kind: string
    review: string
    reviewer: string
    service: string
  }) => void
}
type Grant = {
  rule: Rule
  user: string
  allowWrites: boolean
  signal: AbortSignal
  close: () => void
  expiresAt: number
  calls: number
  send: (request: Request) => Promise<Response>
}
const random = () => randomBytes(32).toString('base64url')
function finish(res: ServerResponse, status: number) {
  if (res.headersSent || res.destroyed) res.destroy()
  else res.writeHead(status).end()
}
function header(req: IncomingMessage, name: string) {
  const values = req.headersDistinct[name]
  return values?.length === 1 ? values[0]! : ''
}

async function serve(
  req: IncomingMessage,
  res: ServerResponse,
  grant: Grant,
  approved: () => boolean,
) {
  const { rule } = grant
  const meta = query(
    {
      path: header(req, 'x-potty-path'),
      method: header(req, 'x-potty-method'),
      type: header(req, 'x-potty-type'),
    },
    grant.allowWrites,
  )
  if (!within(meta.path, rule.path)) return finish(res, 400)
  const length = Number(req.headers['content-length'] ?? 0)
  if (
    !Number.isSafeInteger(length) ||
    length < 0 ||
    length > rule.maxUpload ||
    (length && ['GET', 'HEAD'].includes(meta.method))
  )
    return finish(res, 413)
  const stopped = new AbortController()
  const cancel = () => stopped.abort()
  const signal = AbortSignal.any([
    grant.signal,
    stopped.signal,
    AbortSignal.timeout(rule.timeoutMs),
  ])
  signal.throwIfAborted()
  let rejectPending: ((reason: unknown) => void) | undefined
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  const interrupt = () => {
    rejectPending?.(signal.reason)
    void reader?.cancel().catch(() => {})
    if (!req.complete) req.destroy()
    finish(res, 502)
  }
  res.once('close', cancel)
  signal.addEventListener('abort', interrupt, { once: true })
  let upstream: Response | undefined
  try {
    const body = Buffer.alloc(length)
    let offset = 0
    for await (const part of req) {
      body.set(part, offset)
      offset += part.length
    }
    signal.throwIfAborted()
    if (offset !== length || !approved()) return finish(res, 410)
    const request = new Request('http://localhost' + meta.path, {
      method: meta.method,
      signal,
      redirect: 'error',
      credentials: 'omit',
      headers: meta.type ? { 'content-type': meta.type } : {},
      body: length ? body : undefined,
    })
    // An adapter can stall before returning headers or between chunks. Keep
    // the request signal alive and release our slot even if it ignores abort.
    const pending = Promise.withResolvers<Response>()
    rejectPending = pending.reject
    void grant.send(request).then((result) => {
      if (signal.aborted) void result.body?.cancel().catch(() => {})
      else pending.resolve(result)
    }, pending.reject)
    upstream = await pending.promise
    rejectPending = undefined
    request.signal.throwIfAborted()
    signal.throwIfAborted()
    const { status, type } = reply({
      status: upstream.status,
      type: upstream.headers.get('content-type') ?? '',
    })
    const write = upstream.body && hasBody(meta.method, status)
    let sent = 0
    // Deliver only inert binary data to the trusted origin. No redirects,
    // Set-Cookie, origin credentials or executable MIME types cross this hop.
    res.setHeader('content-type', 'application/octet-stream')
    res.setHeader('x-potty-status', status)
    if (type) res.setHeader('x-potty-type', type)
    if (write) {
      reader = upstream.body!.getReader()
      for (;;) {
        const { done, value: chunk } = await reader.read()
        signal.throwIfAborted()
        if (done) break
        sent += chunk.length
        if (sent > rule.maxDownload || !approved())
          throw Error('Transfer stopped')
        if (!res.write(chunk)) await once(res, 'drain', { signal })
      }
    }
    res.end()
  } catch {
    finish(res, 502)
  } finally {
    res.off('close', cancel)
    signal.removeEventListener('abort', interrupt)
    cancel()
    if (reader) void reader.cancel().catch(() => {})
    else void upstream?.body?.cancel().catch(() => {})
  }
}

export function createReviewGateway({
  policy,
  proxyKey,
  expires,
  netbird,
  overlay,
  https = forward,
  internet,
  audit,
}: Settings) {
  const { origin, services } = validatePolicy(policy)
  if (
    !/^[a-f0-9]{64}$/.test(proxyKey) ||
    typeof expires !== 'function' ||
    (netbird && overlay)
  )
    throw Error('Expected one trusted gateway configuration')
  const web =
    internet && prepareInternet(internet.config, origin, internet.lookup)
  if (
    services.some((rule) => rule.target.kind === 'internet') &&
    (!web ||
      netbird ||
      overlay ||
      services.some((rule) => rule.target.kind === 'netbird'))
  )
    throw Error(
      'Public internet requires a dedicated gateway with an explicit internet profile',
    )
  const expected = Buffer.from('Bearer ' + proxyKey)
  const host = new URL(origin).host
  const rules = new Map(services.map((rule) => [random(), rule]))
  const grants = new Map<string, Grant>()
  const active = new Map(services.map((rule) => [rule, slots(rule.maxActive)]))
  const transfers = slots(8)
  let calls = 0
  let busy = 0
  let queued = 0
  let closed = false
  function report(kind: string, rule: Rule, user: string) {
    try {
      audit?.({ kind, review: rule.review, reviewer: user, service: rule.id })
    } catch {}
  }
  function limit(review: string) {
    try {
      const time = expires(review)
      if (Number.isSafeInteger(time) && time > Date.now()) return time
    } catch {}
    revoke(review)
    return 0
  }
  function revoke(review: string, user?: string) {
    // Drop future authorization as well. A new approved policy is required.
    for (const rule of rules.values()) {
      if (rule.review === review)
        rule.users = rule.users.filter(
          (id) => user !== undefined && id !== user,
        )
    }
    for (const grant of grants.values())
      if (
        grant.rule.review === review &&
        (user === undefined || grant.user === user)
      )
        grant.close()
  }
  function open(rule: Rule, user: string, writes: boolean, expiresAt: number) {
    const key = random()
    const controller = new AbortController()
    const { signal } = controller
    function close() {
      if (!grants.delete(key)) return
      clearTimeout(timer)
      controller.abort()
      report('closed', rule, user)
    }
    const target = rule.target
    const service =
      target.kind === 'netbird' && netbird
        ? pairPrivateService({
            client: netbird,
            host: target.address,
            port: target.port,
            expiresAt,
            allowWrites: writes,
            signal,
          })
        : undefined
    const send =
      target.kind === 'internet'
        ? web!(https)
        : (input: Request) =>
            target.kind === 'https'
              ? https(target, input)
              : service
                ? service.fetch(input)
                : forward(target, input, overlay)
    const timer = setTimeout(close, expiresAt - Date.now()).unref()
    grants.set(key, {
      rule,
      user,
      allowWrites: writes,
      signal,
      close,
      expiresAt,
      calls: 0,
      send,
    })
    void service?.closed.then(close)
    report('opened', rule, user)
    return key
  }

  function monitor(grant: Grant, res: ServerResponse) {
    // Bind authority to an unbuffered response owned by the signed-in page.
    // The timer is also a bounded review-expiry check while the service is idle.
    const pulse = () => {
      if (
        grant.signal.aborted ||
        !limit(grant.rule.review) ||
        res.destroyed ||
        !res.write(Uint8Array.of(1))
      )
        grant.close()
    }
    const timer = setInterval(pulse, 10000).unref()
    grant.signal.addEventListener(
      'abort',
      () => {
        clearInterval(timer)
        if (!res.destroyed) res.end()
      },
      { once: true },
    )
    res.once('close', grant.close)
    res.setHeader('content-type', 'application/octet-stream')
    res.setHeader('X-Accel-Buffering', 'no')
    pulse()
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'; sandbox",
    )
    const action = /^\/review-gateway\/(list|open|call|close)$/.exec(
      req.url ?? '',
    )?.[1]
    const proof = Buffer.from(header(req, 'authorization'))
    const user = header(req, 'x-potty-reviewer')
    const review = header(req, 'x-potty-review')
    if (
      closed ||
      !action ||
      req.method !== 'POST' ||
      header(req, 'origin') !== origin ||
      header(req, 'host') !== host ||
      header(req, 'sec-fetch-site') !== 'same-origin' ||
      req.headers['content-encoding'] ||
      req.headers['transfer-encoding'] ||
      proof.length !== expected.length ||
      !timingSafeEqual(proof, expected) ||
      !reviewer(user) ||
      !/^[a-f0-9]{64}$/.test(review)
    )
      return finish(res, 403)
    if (action !== 'call' && Number(req.headers['content-length'] ?? 0) !== 0)
      return finish(res, 400)
    function allowed(rule: Rule) {
      return (
        rule.review === review &&
        rule.users.includes(user) &&
        (rule.target.kind === 'https' ||
          (rule.target.kind === 'internet' ? !!web : !!netbird || !!overlay))
      )
    }
    const key = header(req, 'x-potty-grant')
    const grant = grants.get(key)
    if (action === 'close') {
      if (!secret(key)) return finish(res, 400)
      if (grant && (grant.user !== user || grant.rule.review !== review))
        return finish(res, 403)
      grant?.close()
      return finish(res, 204)
    }
    if (action === 'list') {
      const offers = []
      for (const [revision, rule] of rules) {
        if (!allowed(rule)) continue
        const { id, service, target, path, allowWrites, ttlSeconds } = rule
        offers.push({
          revision,
          id,
          service,
          kind: target.kind,
          path,
          allowWrites,
          ttlSeconds,
        })
      }
      res.setHeader('content-type', 'application/json')
      return res.end(
        JSON.stringify(offers.length && limit(review) ? offers : []),
      )
    }
    if (action === 'open') {
      const rule = rules.get(header(req, 'x-potty-offer'))
      const access = header(req, 'x-potty-writes')
      const watched = header(req, 'x-potty-monitor')
      if (req.headers['x-potty-monitor'] !== undefined && watched !== 'yes')
        return finish(res, 400)
      if (
        !rule ||
        !allowed(rule) ||
        (rule.target.kind === 'internet'
          ? header(req, 'x-potty-internet') !== 'public-https' ||
            watched !== 'yes'
          : req.headers['x-potty-internet'] !== undefined) ||
        !(access === 'no' || (access === 'yes' && rule.allowWrites))
      )
        return finish(res, 403)
      const expiresAt = Math.min(
        limit(review),
        Date.now() + rule.ttlSeconds * 1000,
      )
      if (expiresAt <= Date.now()) return finish(res, 410)
      if (
        grants.size >= 128 ||
        [...grants.values()].some(
          (g) =>
            g.user === user &&
            g.rule.review === review &&
            g.rule.service === rule.service,
        )
      )
        return finish(res, 409)
      const token = open(rule, user, access === 'yes', expiresAt)
      res.setHeader('x-potty-grant', token)
      res.setHeader('x-potty-expires', expiresAt)
      if (watched === 'yes') return monitor(grants.get(token)!, res)
      return finish(res, 204)
    }
    if (!grant || grant.user !== user || grant.rule.review !== review)
      return finish(res, 403)
    const { rule } = grant
    const approved = () =>
      !grant.signal.aborted && Date.now() < grant.expiresAt && !!limit(review)
    if (!approved()) return finish(res, 410)
    const own = active.get(rule)!
    // Every waiting call holds a connection. Leave some for revocations.
    if (
      grant.calls >= rule.maxCalls ||
      ((own.full || transfers.full) && queued >= 16)
    )
      return finish(res, 429)
    const gone = new AbortController()
    const cancel = () => gone.abort()
    res.once('close', cancel)
    const waiting = AbortSignal.any([
      grant.signal,
      gone.signal,
      AbortSignal.timeout(rule.timeoutMs),
    ])
    let leave: (() => void) | undefined
    let done: (() => void) | undefined
    queued++
    try {
      leave = await own.take(waiting)
      done = await transfers.take(waiting)
    } catch {
      leave?.()
      return finish(res, grant.signal.aborted ? 410 : 429)
    } finally {
      queued--
      res.off('close', cancel)
    }
    try {
      if (gone.signal.aborted) return
      if (!approved()) return finish(res, 410)
      if (grant.calls >= rule.maxCalls) return finish(res, 429)
      busy++
      grant.calls++
      calls++
      report('call', rule, user)
      try {
        await serve(req, res, grant, approved)
      } finally {
        busy--
      }
    } finally {
      done()
      leave()
    }
  }
  const server = createServer(
    { requestTimeout: 60000, headersTimeout: 10000 },
    (req, res) => {
      void handle(req, res).catch(() => finish(res, 400))
    },
  )
  // Reserve room for calls and revocations beyond the 128 monitored grants.
  server.maxConnections = 160
  server.setTimeout(60_000)
  function close() {
    if (closed) return
    closed = true
    for (const grant of grants.values()) grant.close()
    server.close()
  }
  return {
    server,
    close,
    revoke,
    stats: () => ({
      grants: grants.size,
      calls,
      active: busy,
    }),
  }
}

if (import.meta.main) {
  const {
    POTTY_STORE: directory,
    POTTY_REPOSITORY: repository,
    POTTY_PROXY_KEY: proxyKey,
    POTTY_POLICY: policy,
    POTTY_PUBLIC_INTERNET: internet,
    POTTY_NETBIRD_IP: address,
    POTTY_NETBIRD_DEVICE: device,
  } = process.env
  if (
    !directory ||
    !repository ||
    !proxyKey ||
    !policy ||
    !!address !== !!device
  )
    throw Error('Review gateway configuration required')
  const gateway = createReviewGateway({
    policy: JSON.parse(readFileSync(policy, 'utf8')),
    internet: internet
      ? { config: JSON.parse(readFileSync(internet, 'utf8')) }
      : undefined,
    proxyKey,
    overlay: address && device ? { address, device } : undefined,
    expires(id) {
      return JSON.parse(
        readPrivate(directory, repository, id, 'json', Date.now()).toString(),
      ).expiresAt
    },
    audit: (event) => console.log(JSON.stringify(event)),
  })
  process.once('SIGINT', gateway.close)
  process.once('SIGTERM', gateway.close)
  gateway.server.listen(Number(process.env.PORT ?? 8792), '127.0.0.1')
}
