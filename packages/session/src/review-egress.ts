// This module lives in the trusted owner. Only an opaque message port and
// the synthetic route cross into the worker. Linux sees plain HTTP locally.
import { digest } from '../../protocol/src/files.ts'
import { reviewMetadata } from '../../protocol/src/review.ts'
import { createAppServer } from './app.ts'
import { allowed, prefix } from './review-egress-path.ts'
import {
  listGatewayServices,
  openGatewayService,
  type GatewayOffer,
} from '../../network/src/review-gateway.ts'

export interface EgressOptions {
  signal?: AbortSignal
  /** Revoke on transport loss with a streaming authorization proxy. */
  monitor?: boolean
  /** Optional trusted, authenticated transport for the same origin. */
  send?: (url: string, init: RequestInit) => Promise<Response>
}
export interface EgressOffer {
  /** The approved code may choose public HTTPS names under this grant. */
  readonly internet?: true
  readonly id: string
  readonly host: string
  readonly path: string
  readonly ttlSeconds: number
}
export interface EgressGrant {
  /** Approved requests passed to the gateway. Excludes denied paths. */
  readonly requestCount?: number
  /** Public Internet only. First eight requested names, including denials.
   * Treat as untrusted text. Excludes paths, replies and query strings. */
  readonly requestedHosts?: readonly string[]
  readonly host: string
  readonly path: string
  readonly sha256: string
  readonly expiresAt: number
  readonly signal: AbortSignal
  /** One transfer to the selected review worker. */
  take(): MessagePort
  close(): Promise<void>
}
const choices = new WeakMap<
  EgressOffer,
  { review: string; rule: GatewayOffer }
>()

export async function listReviewEgress(
  review: string,
  options: EgressOptions = {},
): Promise<EgressOffer[]> {
  const rules = await listGatewayServices(review, options)
  return rules
    .filter(
      (rule) =>
        rule.service === 'egress' &&
        (rule.kind === 'https' || rule.kind === 'internet') &&
        !rule.allowWrites &&
        prefix(rule.path),
    )
    .map((rule) => {
      const { id, path, ttlSeconds } = rule
      const offer = Object.freeze({
        id,
        path,
        ttlSeconds,
        host: id + '.egress.invalid',
        ...(rule.kind === 'internet' ? { internet: true as const } : {}),
      })
      choices.set(offer, { review, rule })
      return offer
    })
}

async function publication(
  review: string,
  { send = fetch, signal }: EgressOptions,
) {
  const timeout = AbortSignal.timeout(10000)
  const response = await send('/reviews/' + review + '.json', {
    mode: 'same-origin',
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  })
  if (response.status !== 200 || !response.body)
    throw Error('Review unavailable')
  const bytes = new Uint8Array(2048)
  let length = 0
  for await (const chunk of response.body) {
    bytes.set(chunk, length)
    length += chunk.byteLength
  }
  const input = bytes.subarray(0, length)
  if ((await digest(input)) !== review) throw Error('Review metadata mismatch')
  return reviewMetadata(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input)),
  )
}

/** Call after explicit user approval of this exact review, route and expiry. */
export async function openReviewEgress(
  review: string,
  offer: EgressOffer,
  options: EgressOptions & { allowInternet?: boolean } = {},
): Promise<EgressGrant> {
  const choice = choices.get(offer)
  if (!choice || choice.review !== review)
    throw Error('Select a public route for this review')
  if (
    (options.allowInternet ?? false) !== (choice.rule.kind === 'internet') ||
    (options.allowInternet && options.monitor !== true)
  )
    throw Error('Confirm public HTTPS destinations with a monitored grant')
  choices.delete(offer)
  const { digest: sha256, expiresAt } = await publication(review, options)
  const link = await openGatewayService(review, choice.rule, {
    ...options,
    allowWrites: false,
  })
  const { signal } = link
  if (signal.aborted || link.expiresAt > expiresAt) {
    await link.close()
    throw Error('Grant exceeds review lifetime')
  }
  const { host, path } = offer
  let requestCount = 0
  const names = offer.internet ? new Set<string>() : undefined
  const { port1, port2 } = new MessageChannel()
  const server = createAppServer((target, init) => {
    signal.throwIfAborted()
    if (
      !allowed(target, path) ||
      !['GET', 'HEAD'].includes(init.method!) ||
      init.body
    )
      throw Error('Denied request')
    requestCount++
    if (names && names.size < 8) {
      const host = target.split(/[/?]/, 3)[2]
      if (host && /^[a-z0-9.-]{1,253}$/.test(host)) names.add(host)
    }
    return link.fetch(
      new Request('http://localhost' + target, {
        method: init.method,
        signal: init.signal,
        redirect: 'error',
        credentials: 'omit',
      }),
    )
  })
  let taken = false
  const revoke = () => void link.close().catch(() => {})
  signal.addEventListener(
    'abort',
    () => {
      names?.clear()
      port1.postMessage('revoke')
      port1.close()
      if (!taken) port2.close()
      server.cancelAll()
    },
    { once: true },
  )
  port1.addEventListener('close', revoke, { once: true })
  port1.addEventListener('message', ({ data }) => {
    if (data === 'revoke') revoke()
  })
  server.serve(port1)
  return Object.freeze({
    host,
    path,
    sha256,
    signal,
    expiresAt: link.expiresAt,
    get requestedHosts() {
      return names && Array.from(names)
    },
    get requestCount() {
      return requestCount
    },
    take() {
      signal.throwIfAborted()
      if (taken || Date.now() >= link.expiresAt)
        throw Error('Egress grant unavailable')
      taken = true
      return port2
    },
    close: link.close,
  })
}
