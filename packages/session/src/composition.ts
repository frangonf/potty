import { Request as LocalRequest } from './preview-upload-request.ts'
import { requestBody, uploadBytes } from './review-http.ts'
import type {
  Environment,
  ServiceFetcher,
  ServiceGrant,
} from './environment.ts'

export type CompositionEndpoint = { review: string; service: string }
export type CompositionLink = {
  from: CompositionEndpoint
  to: CompositionEndpoint | { external: string }
  /** Optional GET performed after consent, before enabling the route. */
  health?: string
}
export interface CompositionPlan {
  version: 1
  reviews: Record<string, { sha256: string; dependsOn?: string[] }>
  external?: string[]
  links: Record<string, CompositionLink>
}
export type LinkMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
export interface LinkConsent {
  methods: readonly LinkMethod[]
  expiresAt: number
  signal?: AbortSignal
}
export interface CompositionBindings {
  /** Already running reviews are borrowed. The group owns reviews it starts. */
  reviews: Record<string, Environment>
  /** Caller-approved single-service adapters. These remain caller-owned. */
  external?: Record<
    string,
    { fetch: ServiceFetcher; signal: AbortSignal; expiresAt: number }
  >
  signal?: AbortSignal
}
export interface Composition {
  readonly state: 'idle' | 'starting' | 'ready' | 'failed' | 'disposed'
  readonly plan: CompositionPlan
  start(): Promise<void>
  connect(
    name: string,
    consent: LinkConsent,
  ): Promise<
    ServiceGrant & {
      readonly methods: readonly LinkMethod[]
      readonly requestCount: number
    }
  >
  dispose(): Promise<void>
}

function object(value: unknown, keys?: string[]) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    (keys && Object.keys(value).some((key) => !keys.includes(key)))
  )
    throw Error('Invalid composition record')
  return value as Record<string, unknown>
}
function name(value: unknown) {
  if (
    typeof value !== 'string' ||
    value === 'constructor' ||
    !/^[a-z][a-z0-9-]{0,31}$/.test(value)
  )
    throw Error('Invalid composition name')
  return value
}
function list(value: unknown) {
  if (
    !Array.isArray(value) ||
    value.length > 8 ||
    new Set(value).size !== value.length
  )
    throw Error('Expected up to eight distinct names')
  return Array.from(value, name)
}
function entries(value: unknown, maximum: number) {
  const values = Object.entries(object(value))
  if (!values.length || values.length > maximum)
    throw Error('Invalid composition size')
  return values
}

function order(plan: CompositionPlan) {
  const done = new Set<string>(),
    pending = new Set<string>()
  function visit(key: string) {
    if (done.has(key)) return
    if (pending.has(key)) throw Error('Cyclic review dependencies')
    if (!Object.hasOwn(plan.reviews, key))
      throw Error('Unknown review dependency')
    pending.add(key)
    const dependencies = new Set(plan.reviews[key]!.dependsOn)
    for (const { from, to } of Object.values(plan.links))
      if (from.review === key && 'review' in to) dependencies.add(to.review)
    for (const dep of [...dependencies].sort()) visit(dep)
    pending.delete(key)
    done.add(key)
  }
  for (const key of Object.keys(plan.reviews).sort()) visit(key)
  return [...done]
}

/** Inspect an inert JSON value. This cannot load, start or authorize a service. */
export function parseComposition(value: unknown): CompositionPlan {
  const root = object(value, ['version', 'reviews', 'external', 'links'])
  if (root.version !== 1) throw Error('Unsupported composition version')
  const plan: CompositionPlan = { version: 1, reviews: {}, links: {} }
  for (const [key, item] of entries(root.reviews, 8)) {
    const { sha256, dependsOn } = object(item, ['sha256', 'dependsOn'])
    if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256))
      throw Error('Expected an immutable review digest')
    plan.reviews[name(key)] =
      dependsOn === undefined
        ? { sha256 }
        : { sha256, dependsOn: list(dependsOn) }
  }
  if (root.external !== undefined) {
    plan.external = list(root.external)
    for (const key of plan.external)
      if (Object.hasOwn(plan.reviews, key))
        throw Error('Ambiguous service name')
  }
  function endpoint(input: unknown) {
    const node = object(input, ['review', 'service'])
    const review = name(node.review)
    if (!Object.hasOwn(plan.reviews, review)) throw Error('Unknown review')
    return { review, service: name(node.service) }
  }
  const sources = new Set<string>()
  for (const [key, item] of entries(root.links, 16)) {
    const row = object(item, ['from', 'to', 'health'])
    const from = endpoint(row.from)
    const source = from.review + '.' + from.service
    if (sources.has(source)) throw Error('Duplicate service route')
    sources.add(source)
    const target = object(row.to)
    let to: CompositionLink['to']
    if (Object.hasOwn(target, 'external')) {
      const external = name(object(target, ['external']).external)
      if (!plan.external?.includes(external))
        throw Error('Unknown external service')
      to = { external }
    } else to = endpoint(target)
    const link: CompositionLink = { from, to }
    if (row.health !== undefined) {
      if (
        typeof row.health !== 'string' ||
        row.health.length > 241 ||
        !/^\/(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*)*)?$/.test(
          row.health,
        )
      )
        throw Error('Expected a local health path')
      link.health = row.health
    }
    plan.links[name(key)] = link
  }
  order(plan)
  return plan
}

// A caller may supply a slow external adapter. Revoke even if the adapter
// ignores cancellation. Discard its eventual response without retrying.
async function forward(provider: ServiceFetcher, request: Request) {
  const { signal } = request
  signal.throwIfAborted()
  const cancelled = Promise.withResolvers<never>()
  const abort = () => cancelled.reject(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  const type = request.headers.get('content-type')
  try {
    // Copying the request would drop its body where Request.body is missing.
    const body = await uploadBytes(requestBody(request), signal)
    signal.throwIfAborted()
    const pending = provider(
      new LocalRequest(request.url, {
        method: request.method,
        body,
        headers: type ? { 'content-type': type } : {},
        credentials: 'omit',
        redirect: 'error',
        referrer: '',
        referrerPolicy: 'no-referrer',
        signal,
      }),
    ).then((response) => {
      if (
        signal.aborted ||
        response.redirected ||
        response.status < 200 ||
        (response.status >= 300 && response.status < 400)
      ) {
        void response.body?.cancel().catch(() => {})
        throw Error('Service response unavailable')
      }
      const mime = response.headers.get('content-type')
      return new Response(response.body, {
        status: response.status,
        headers: mime ? { 'content-type': mime } : {},
      })
    })
    return await Promise.race([pending, cancelled.promise])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

/** Compose named preview routes without changing Linux network permissions. */
export function createComposition(
  value: unknown,
  bindings: CompositionBindings,
): Composition {
  const plan = parseComposition(value)
  const sequence = order(plan)
  const nodes = new Map<string, Environment>()
  const slots = new Map<
    string,
    NonNullable<CompositionBindings['external']>[string]
  >()
  const { signal } = bindings
  signal?.throwIfAborted()
  for (const key of sequence) {
    const env = bindings.reviews[key]
    if (
      !Object.hasOwn(bindings.reviews, key) ||
      !env ||
      env.sha256 !== plan.reviews[key]!.sha256 ||
      !['idle', 'ready'].includes(env.state) ||
      [...nodes.values()].includes(env)
    )
      throw Error('Expected an independent review matching ' + key)
    nodes.set(key, env)
  }
  for (const key of plan.external ?? []) {
    const slot = bindings.external?.[key]
    if (
      !slot ||
      !Object.hasOwn(bindings.external!, key) ||
      typeof slot.fetch !== 'function' ||
      !(slot.signal instanceof AbortSignal) ||
      !Number.isSafeInteger(slot.expiresAt)
    )
      throw Error('Missing external binding for ' + key)
    slots.set(key, {
      fetch: slot.fetch.bind(slot),
      signal: slot.signal,
      expiresAt: slot.expiresAt,
    })
  }
  for (const { from, to } of Object.values(plan.links)) {
    for (const endpoint of [from, to]) {
      if (
        'review' in endpoint &&
        !nodes.get(endpoint.review)!.services().includes(endpoint.service)
      )
        throw Error('Undeclared composition service')
    }
  }
  const life = new AbortController()
  const owned: Environment[] = []
  let state: Composition['state'] = 'idle'
  let starting: Promise<void> | undefined
  let closing: Promise<void> | undefined

  function stop() {
    void dispose().catch(() => {})
  }
  function release() {
    if (!closing) {
      closing = Promise.resolve().then(async () => {
        const failures: unknown[] = []
        for (const node of owned.reverse()) {
          try {
            await node.dispose()
          } catch (error) {
            failures.push(error)
          }
        }
        if (failures.length)
          throw new AggregateError(failures, 'Failed to dispose reviews')
      })
      signal?.removeEventListener('abort', stop)
      life.abort()
    }
    return closing
  }
  function dispose() {
    state = 'disposed'
    return release()
  }
  signal?.addEventListener('abort', stop, { once: true })

  async function start() {
    try {
      for (const node of nodes.values()) {
        life.signal.throwIfAborted()
        if (node.state === 'idle') {
          owned.push(node)
          await node.start()
        }
        life.signal.throwIfAborted()
        if (node.state !== 'ready') throw Error('Review unavailable')
      }
      if ([...nodes.values()].some((node) => node.state !== 'ready'))
        throw Error('Review unavailable')
      state = 'ready'
    } catch (error) {
      if (state !== 'disposed') state = 'failed'
      await release()
      throw error
    }
  }

  async function connect(key: string, consent: LinkConsent) {
    if (state !== 'ready' || !Object.hasOwn(plan.links, key))
      throw Error('Composition route unavailable')
    const { from, to, health } = plan.links[key]!
    const { methods, expiresAt } = consent
    const source = nodes.get(from.review)!
    const target = 'review' in to ? nodes.get(to.review) : undefined
    const external = 'external' in to ? slots.get(to.external) : undefined
    if (source.state !== 'ready' || (target && target.state !== 'ready'))
      throw Error('Review unavailable')
    const now = Date.now()
    if (
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= now ||
      expiresAt - now > 3600000 ||
      (external && expiresAt > external.expiresAt) ||
      !Array.isArray(methods) ||
      !methods.length ||
      methods.length > 6 ||
      new Set(methods).size !== methods.length ||
      !Array.from(methods).every((m) =>
        ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(m),
      ) ||
      (health && !methods.includes('GET'))
    )
      throw Error('Expected explicit methods, health consent and expiry')
    const allowed: readonly LinkMethod[] = Object.freeze(Array.from(methods))
    const lifetime = AbortSignal.any([
      life.signal,
      source.signal,
      target?.signal ?? external!.signal,
      ...(consent.signal ? [consent.signal] : []),
    ])
    lifetime.throwIfAborted()
    const serve: ServiceFetcher =
      'review' in to
        ? (request) => target!.fetchGuest(request, to.service)
        : external!.fetch
    let enabled = !health
    let requestCount = 0
    // Reserve the source first. A competing grant must fail before any probe.
    const grant = source.connect(
      from.service,
      async (request) => {
        lifetime.throwIfAborted()
        if (!enabled) return new Response('Checking service', { status: 503 })
        if (!allowed.some((method) => method === request.method))
          return new Response('Method denied', { status: 403 })
        if (Date.now() >= expiresAt) throw Error('Expired composition grant')
        requestCount++
        return forward(serve, request)
      },
      {
        expiresAt,
        allowWrites: allowed.some((m) => m !== 'GET' && m !== 'HEAD'),
        signal: lifetime,
      },
    )
    try {
      if (health) {
        const signal = AbortSignal.any([
          grant.signal,
          AbortSignal.timeout(10000),
        ])
        const response = await forward(
          serve,
          new Request('http://localhost' + health, { signal }),
        )
        void response.body?.cancel().catch(() => {})
        if (!response.ok) throw Error('Health check failed')
        signal.throwIfAborted()
      }
      grant.signal.throwIfAborted()
      if (Date.now() >= expiresAt) throw Error('Expired composition grant')
      enabled = true
      return {
        ...grant,
        methods: allowed,
        get requestCount() {
          return requestCount
        },
      }
    } catch (error) {
      grant.close()
      throw error
    }
  }
  return {
    get plan() {
      return structuredClone(plan)
    },
    get state() {
      return state
    },
    start() {
      if (state === 'idle') {
        state = 'starting'
        starting = Promise.resolve().then(start)
      }
      if (state === 'starting' || state === 'ready') return starting!
      return Promise.reject(Error('Composition unavailable'))
    },
    connect,
    dispose,
  }
}
