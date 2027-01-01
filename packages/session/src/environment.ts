// Framework-independent lifecycle for one explicitly started browser review.
import {
  createGuest,
  type GuestWorkspace,
  type PreparedRuntime,
  type RuntimePreparation,
  type RuntimeTarget,
  type ReviewDisk,
  type WorkFile,
} from './guest.ts'
import type { Workspace, Listener, Attachment } from './index.ts'
import {
  MAX_REVIEW_BYTES,
  encodeReview,
  parseReview,
  serviceOrder,
  reviewMetadata,
} from '../../protocol/src/review.ts'
import { digest, isByteArray, validateFiles } from '../../protocol/src/files.ts'
import { exactBytes, hex } from './review-disk.ts'
import { tryPublicLayer } from './review-layer.ts'
import { filePatch, selectedFiles } from './review-files.ts'
import { router, localURL, grantService } from './review-route.ts'
import { socketProtocols } from './review-ws.ts'
import { portAccess } from './review-port-access.ts'
import { requestService } from './review-http.ts'
import { followLog, logFile } from './review-output.ts'
import type { ReviewStep } from './review-types.ts'
import type { EgressGrant } from './review-egress.ts'
import type { ReviewManifest, ReviewMetadata } from '../dist/review-schema.mjs'

export type {
  ReviewManifest,
  ReviewMetadata,
  ReviewDisk,
  WorkFile,
  ReviewStep,
  PreparedRuntime,
  RuntimePreparation,
  RuntimeTarget,
}
export { prepareRuntime, runtimeTarget } from './guest.ts'
export { filePatch } from './review-files.ts'

export type Artifact = { bytes: Uint8Array; sha256: string }
export type EnvironmentState =
  | 'idle'
  | 'starting'
  | 'ready'
  | 'resetting'
  | 'restarting'
  | 'failed'
  | 'disposed'
export type EnvironmentOptions = {
  artifact: Artifact
  disk: ReviewDisk
  mode?: 'review' | 'development'
  /** By default all services must become ready. Inspection preserves the guest
   * for repairs after a known service readiness failure. Check unavailableServices(). */
  startup?: 'strict' | 'inspect'
  assets?: string
  cache?: boolean
  /** Consume a matching prepared runtime at start. The caller owns it until then. */
  prepared?: PreparedRuntime
  /** Prepare an empty restricted network device. No grant is inherited. */
  egress?: boolean
  /** Public startup phases. Calls never contain PR output or guest data. */
  onProgress?: (step: ReviewStep) => void
  /** Optional file selection applied before services start. */
  changes?: WorkFile[]
  signal?: AbortSignal
}
export type ServiceFetcher = (request: Request) => Promise<Response>
export type ServiceGrant = {
  readonly signal: AbortSignal
  readonly expiresAt: number
  readonly allowWrites: boolean
  close(): void
}

/** A disposable browser display provider for one unprivileged guest TCP listener. */
export type TemporaryPort = {
  readonly port: number
  readonly expiresAt: number
  readonly signal: AbortSignal
  fetch: ServiceFetcher
  close(): void
}

export interface Environment {
  readonly manifest: ReviewManifest
  readonly state: EnvironmentState
  readonly mode: 'review' | 'development'
  readonly sha256: string
  /** Whether this guest can take an approved outbound grant. */
  readonly egress: boolean
  /** Transfer one approved guest route until the next reset, restart or disposal. */
  attachEgress(grant: EgressGrant): Promise<void>
  /** The current generation, invalidated on restart, reset and disposal. */
  readonly signal: AbortSignal
  /** Borrow this workspace while ready. Dispose through the owner. */
  readonly workspace: Workspace
  onState(listener: (state: EnvironmentState) => void): () => void
  start(): Promise<void>
  services(): string[]
  /** Failed services and their unstarted dependents, in startup order. */
  unavailableServices(): string[]
  /** Passive observation of the guest's IPv4 socket table. This grants no access. */
  listPorts(): Promise<number[]>
  /** Explicitly grant GET and HEAD on an additional listening port for up to five minutes. */
  openPort(
    port: number,
    options: { expiresAt: number; signal?: AbortSignal },
  ): Promise<TemporaryPort>
  openShell(listener: Listener): Promise<Attachment>
  openLog(service: string, listener: Listener): Promise<Attachment>
  /** Request URL is always http://localhost/path, without the guest port. */
  fetch(request: Request, service?: string): Promise<Response>
  /** Direct local service only. Never forwards another review's grant. */
  fetchGuest(request: Request, service: string): Promise<Response>
  /** Export the compiled frontend with one direct guest route. No external grants or development server. */
  application(service: string): {
    readonly signal: AbortSignal
    fetch: ServiceFetcher
  }
  /** Transfers a WebSocket channel and settles when the connection ends. */
  webSocket(
    path: string,
    protocols: string[],
    channel: MessagePort,
    options?: { service?: string; signal?: AbortSignal },
  ): Promise<void>
  /** Explicitly replace one service with a trusted, time-bound provider. */
  connect(
    service: string,
    provider: ServiceFetcher,
    options: { expiresAt: number; allowWrites?: boolean; signal?: AbortSignal },
  ): ServiceGrant
  files(): Promise<WorkFile[]>
  original(): WorkFile[]
  write(path: string, bytes: Uint8Array): Promise<void>
  patch(): Promise<string>
  fork(options?: {
    signal?: AbortSignal
    prepared?: PreparedRuntime
    onProgress?: (step: ReviewStep) => void
  }): Promise<Environment>
  restart(service: string): Promise<void>
  reset(): Promise<void>
  dispose(): Promise<void>
}

async function download(
  id: string,
  extension: 'bin' | 'json',
  signal?: AbortSignal,
) {
  if (!hex(id)) throw Error('Invalid review ID')
  const response = await fetch('/reviews/' + id + '.' + extension, {
    mode: 'same-origin',
    credentials: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(90000)])
      : AbortSignal.timeout(90000),
  })
  if (response.status === 503)
    throw Error('Review service busy. Try again shortly.')
  if (response.status !== 200)
    throw Error('Review unavailable. Check access and expiry.')
  return response
}

export async function readReviewMetadata(
  id: string,
  signal?: AbortSignal,
): Promise<ReviewMetadata> {
  const response = await download(id, 'json', signal)
  const data = new Uint8Array(2048)
  let length = 0
  if (!response.body) throw Error('Missing review metadata')
  for await (const chunk of response.body) {
    data.set(chunk, length)
    length += chunk.byteLength
  }
  const bytes = data.subarray(0, length)
  if ((await digest(bytes)) !== id)
    throw Error('Review metadata digest mismatch')
  return reviewMetadata(
    JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)),
  )
}

/** Load inert bytes. No guest, scripts, network policy or display starts. */
export async function loadReview(
  id: string,
  signal?: AbortSignal,
  options?: { publicLayers?: boolean },
): Promise<{ metadata: ReviewMetadata; artifact: Artifact }> {
  const metadata = await readReviewMetadata(id, signal)
  let bytes =
    options?.publicLayers === true && metadata.visibility === 'public'
      ? await tryPublicLayer(id, metadata, signal)
      : undefined
  if (!bytes) {
    bytes = await exactBytes(
      await download(id, 'bin', signal),
      metadata.bytes,
      signal,
    )
    if ((await digest(bytes)) !== metadata.digest)
      throw Error('Review artifact digest mismatch')
  }
  reviewMetadata(metadata)
  signal?.throwIfAborted()
  return { metadata, artifact: { bytes, sha256: metadata.digest } }
}

/** Read a selected file without publishing it, loading a runtime or granting trust.
 * A digest calculated from the file is a content ID, not proof of authorship. */
export async function readArtifact(
  file: Blob,
  options: { sha256?: string; signal?: AbortSignal } = {},
): Promise<Artifact> {
  const { sha256: expected, signal } = options
  signal?.throwIfAborted()
  if (expected !== undefined && !hex(expected))
    throw Error('Invalid review artifact digest')
  const size = file.size
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_REVIEW_BYTES)
    throw Error('Invalid review file size. Select a .potty file up to 64 MiB.')
  const bytes = await exactBytes(new Response(file.stream()), size, signal)
  const sha256 = await digest(bytes)
  signal?.throwIfAborted()
  if (expected !== undefined && sha256 !== expected)
    throw Error('Review artifact digest mismatch')
  parseReview(bytes)
  return { bytes, sha256 }
}

export function inspectArtifact(bytes: Uint8Array): ReviewManifest {
  return parseReview(bytes).manifest
}

function artifactBytes(artifact: Artifact) {
  const { bytes, sha256 } = artifact
  if (
    !isByteArray(bytes) ||
    bytes.byteLength > MAX_REVIEW_BYTES ||
    !hex(sha256)
  )
    throw Error('Invalid review artifact')
  return { bytes: new Uint8Array(bytes), sha256 }
}

function copySelection(manifest: ReviewManifest, changes: WorkFile[]) {
  validateFiles(changes)
  return changes.map(({ path, bytes }) => {
    if (!manifest.editable.includes(path)) throw Error('Unselected file')
    return { path, bytes: new Uint8Array(bytes) }
  })
}

/** Create a standalone artifact from verified inputs and explicit replacements.
 * No runtime state, grants, provenance or other guest files are consulted. */
export async function deriveArtifact(
  artifact: Artifact,
  changes: WorkFile[],
  signal?: AbortSignal,
): Promise<Artifact> {
  signal?.throwIfAborted()
  const original = artifactBytes(artifact)
  const { manifest, files } = parseReview(original.bytes)
  const edits = copySelection(manifest, changes)
  const sourceDigest = await digest(original.bytes)
  signal?.throwIfAborted()
  if (sourceDigest !== original.sha256)
    throw Error('Review artifact digest mismatch')
  if (!edits.length) return original

  const replacements = new Map(
    edits.map(({ path, bytes }) => ['server/' + path, bytes]),
  )
  // Re-run the inventory and the total editable size check after applying
  // the subset. Unselected paths always keep their original bytes.
  const bytes = encodeReview(
    manifest,
    files.map(({ path, bytes }) => ({
      path,
      bytes: replacements.get(path) ?? bytes,
    })),
  )
  const sha256 = await digest(bytes)
  signal?.throwIfAborted()
  return { bytes, sha256 }
}

export function createEnvironment(options: EnvironmentOptions): Environment {
  const {
    artifact,
    disk,
    mode = 'review',
    startup = 'strict',
    assets,
    cache,
    egress = false,
    prepared,
    onProgress,
    changes = [],
    signal,
    ...extra
  } = options
  if (
    Object.keys(extra).length ||
    typeof egress !== 'boolean' ||
    !['strict', 'inspect'].includes(startup) ||
    (onProgress !== undefined && typeof onProgress !== 'function') ||
    !['review', 'development'].includes(mode) ||
    !hex(artifact?.sha256)
  )
    throw Error('Invalid environment options')
  signal?.throwIfAborted()
  if (prepared !== undefined && egress)
    throw Error('A prepared runtime needs an offline review')
  const { bytes, sha256 } = artifactBytes(artifact)
  const { manifest, files } = parseReview(bytes)
  const runtime = structuredClone(disk)
  if (mode === 'development' && !manifest.development)
    throw Error('No development service')
  const services = serviceOrder(manifest, mode === 'development')
  const routes = router(manifest, services, files)
  const temporary = portAccess(
    services.map((name) => manifest.services[name]!.port),
  )
  const edits = copySelection(manifest, changes)
  const baseline = selectedFiles(files, manifest.editable)
  const listeners = new Set<(state: EnvironmentState) => void>()
  const endpoints = new Map<string, MessagePort>()
  const unavailable = new Set<string>()
  const grants = new Map<string, ReturnType<typeof grantService>>()
  const sockets = new Map<AbortController, string>()
  const life = new AbortController()
  let generation = new AbortController()
  let state: EnvironmentState = 'idle'
  let outbound: EgressGrant | undefined
  let guest: GuestWorkspace | undefined
  let starting: Promise<void> | undefined
  let closing: Promise<void> | undefined

  function announce(next: EnvironmentState) {
    if (state === 'disposed') return
    state = next
    for (const listener of [...listeners]) {
      if (state !== next) break
      try {
        listener(next)
      } catch {}
    }
  }
  function ready() {
    if (state !== 'ready' || !guest || generation.signal.aborted)
      throw Error('Environment is not ready')
    return guest
  }
  function service(name: string) {
    if (!services.includes(name)) throw Error('Unknown service')
    return name
  }
  function requireAvailable(name: string) {
    if (unavailable.has(service(name))) throw Error('Service unavailable')
  }
  function direct(name: string, request: Request) {
    request.signal.throwIfAborted()
    if (unavailable.has(name))
      return new Response('Service unavailable', { status: 503 })
    return requestService(endpoints.get(name)!, request, generation.signal)
  }
  function revoke() {
    for (const port of endpoints.values()) port.close()
    endpoints.clear()
    const old = [...grants.values()]
    grants.clear()
    const current = outbound
    outbound = undefined
    // Callbacks on an outbound channel may synchronously re-enter the owner.
    // Invalidate this generation before notifying any transport.
    generation.abort()
    if (current) void current.close().catch(() => {})
    for (const grant of old) grant.access.close()
  }
  async function attach(initial = false) {
    const current = guest!
    current.stopped.throwIfAborted()
    if (initial && startup === 'inspect') {
      const missing = await current.review!.unavailableServices()
      life.signal.throwIfAborted()
      for (const name of missing) unavailable.add(service(name))
    }
    for (const name of services) {
      if (unavailable.has(name)) continue
      life.signal.throwIfAborted()
      const { port1, port2 } = new MessageChannel()
      endpoints.set(name, port2)
      await current.review!.serve(name, port1)
    }
    life.signal.throwIfAborted()
    current.stopped.throwIfAborted()
    announce('ready')
    life.signal.throwIfAborted()
  }
  function invalidate() {
    if (state === 'disposed' || state === 'failed') return
    revoke()
    announce('failed')
  }
  async function failed(error: unknown): Promise<never> {
    invalidate()
    await guest?.dispose()
    throw error
  }
  async function start() {
    life.signal.throwIfAborted()
    if ((await digest(bytes)) !== sha256)
      throw Error('Review artifact digest mismatch')
    life.signal.throwIfAborted()
    guest = await createGuest({
      assets,
      memoryMiB: manifest.memoryMiB,
      signal: life.signal,
      onReviewProgress: onProgress,
      prepared,
      review: {
        bytes,
        sha256,
        disk: runtime,
        mode,
        startup,
        cache,
        egress,
        changes: edits,
      },
    })
    guest.stopped.addEventListener('abort', invalidate, { once: true })
    await attach(true)
  }
  async function replace(name?: string) {
    const current = ready()
    if (name !== undefined) {
      const missing = manifest.services[service(name)]!.dependsOn.find((dep) =>
        unavailable.has(dep),
      )
      if (missing) throw Error('Start dependency ' + missing + ' first.')
    }
    revoke()
    life.signal.throwIfAborted()
    announce(name === undefined ? 'resetting' : 'restarting')
    try {
      life.signal.throwIfAborted()
      if (name === undefined) {
        await current.review!.reset()
        unavailable.clear()
      } else if ((await current.review!.restart(name)) === 'unavailable') {
        unavailable.add(name)
      } else unavailable.delete(name)
      life.signal.throwIfAborted()
      generation = new AbortController()
      await attach(name === undefined)
    } catch (error) {
      return failed(error)
    }
    // The generation is usable even though this particular service is down.
    // Never recover from a transport or validation failure via this path.
    if (name !== undefined && unavailable.has(name))
      throw Error(
        name +
          ' failed its readiness check. Inspect the logs, edit the files and restart the service.',
      )
  }

  const stop = () => {
    void environment.dispose()
  }
  const environment: Environment = {
    get manifest() {
      return structuredClone(manifest)
    },
    get state() {
      return state
    },
    get signal() {
      return generation.signal
    },
    get workspace() {
      return ready()
    },
    sha256,
    mode,
    egress,
    async attachEgress(grant) {
      if (outbound === grant) throw Error('Egress already attached')
      try {
        const current = ready()
        const signal = generation.signal
        if (
          !egress ||
          grant.sha256 !== sha256 ||
          !Number.isSafeInteger(grant.expiresAt) ||
          grant.expiresAt <= Date.now() ||
          grant.expiresAt - Date.now() > 3600000
        )
          throw Error('Egress unavailable for this review')
        grant.signal.throwIfAborted()
        if (outbound && !outbound.signal.aborted)
          throw Error('Revoke the current egress grant first')
        outbound = grant
        const { host, path, expiresAt } = grant
        const channel = grant.take()
        try {
          await current.review!.attachEgress({ host, path, expiresAt, channel })
          signal.throwIfAborted()
          grant.signal.throwIfAborted()
        } catch (error) {
          channel.close()
          throw error
        }
      } catch (error) {
        if (outbound === grant) outbound = undefined
        await grant.close().catch(() => {})
        throw error
      }
    },
    services: () => [...services],
    unavailableServices: () => services.filter((name) => unavailable.has(name)),
    async listPorts() {
      const signal = generation.signal
      const value = await ready().review!.listPorts()
      signal.throwIfAborted()
      return value
    },
    async openPort(port, options) {
      return temporary(ready().review!, generation.signal, port, options)
    },
    onState(listener) {
      if (state === 'disposed') throw Error('Environment disposed')
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    start() {
      if (state === 'starting') return starting!
      if (state === 'ready') return Promise.resolve()
      if (state !== 'idle')
        return Promise.reject(Error('Cannot start a ' + state + ' environment'))
      starting = Promise.resolve().then(start).catch(failed)
      announce('starting')
      return starting
    },
    async openShell(listener) {
      return ready().create(listener, {
        name: 'Shell',
        argv: ['/bin/sh', '-i'],
      })
    },
    async openLog(name, listener) {
      return ready().create(listener, {
        name: service(name) + ' log',
        argv: ['/bin/sh', '-c', followLog, 'log', logFile(name)],
      })
    },
    async fetch(request, name) {
      ready()
      const url = localURL(request)
      const target =
        name === undefined ? routes.service(url.pathname) : service(name)
      request.signal.throwIfAborted()
      if (!target) return routes.asset(request, url.pathname)
      const grant = grants.get(target)
      if (grant) return grant.fetch(request)
      return direct(target, request)
    },
    application(name) {
      ready()
      requireAvailable(name)
      if (name === manifest.development)
        throw Error('Choose a compiled application service')
      const signal = generation.signal
      const compiled =
        mode === 'review'
          ? routes
          : router(manifest, serviceOrder(manifest, false), files)
      return {
        signal,
        async fetch(request) {
          signal.throwIfAborted()
          request.signal.throwIfAborted()
          const url = localURL(request)
          const target = compiled.service(url.pathname)
          if (!target) return compiled.asset(request, url.pathname)
          if (target !== name)
            return new Response('Service unavailable', { status: 403 })
          return environment.fetchGuest(request, name)
        },
      }
    },
    async fetchGuest(request, name) {
      ready()
      localURL(request)
      return direct(service(name), request)
    },
    async webSocket(path, protocols, channel, { service: name, signal } = {}) {
      const current = ready()
      if (
        typeof path !== 'string' ||
        path.length > 8192 ||
        !/^\/[!-~]*$/.test(path) ||
        path.startsWith('//') ||
        path.startsWith('/__potty/') ||
        /[#\\]/.test(path) ||
        !socketProtocols(protocols)
      )
        throw Error('Invalid WebSocket request')
      const url = new URL('http://localhost' + path)
      if (url.pathname + url.search !== path)
        throw Error('Expected a local application path')
      const target =
        name === undefined ? routes.service(url.pathname) : service(name)
      if (
        !target ||
        unavailable.has(target) ||
        grants.has(target) ||
        sockets.size >= 16
      )
        throw Error('WebSocket service unavailable')
      const owned = new AbortController()
      const lifetime = AbortSignal.any([
        generation.signal,
        owned.signal,
        ...(signal ? [signal] : []),
      ])
      lifetime.throwIfAborted()
      sockets.set(owned, target)
      try {
        await current.review!.webSocket(
          target,
          path,
          protocols,
          channel,
          lifetime,
        )
      } finally {
        sockets.delete(owned)
      }
    },
    connect(name, provider, options) {
      ready()
      requireAvailable(name)
      if (grants.has(name)) throw Error('Revoke the current service first')
      const grant = grantService(provider, options, () => grants.delete(name))
      grants.set(name, grant)
      for (const [socket, target] of sockets)
        if (target === name) socket.abort()
      return grant.access
    },
    async files() {
      const signal = generation.signal
      const result = await ready().review!.files()
      signal.throwIfAborted()
      if (
        result.length !== baseline.length ||
        result.some((f, i) => f.path !== baseline[i]?.path)
      )
        throw Error('Invalid file reply')
      return result
    },
    original() {
      return structuredClone(baseline)
    },
    async write(path, data) {
      const signal = generation.signal
      if (!manifest.editable.includes(path))
        throw Error('Expected a selected file')
      await ready().review!.write(path, data)
      signal.throwIfAborted()
    },
    async patch() {
      const now = await environment.files()
      return now
        .map(({ path, bytes }, i) => filePatch(path, baseline[i]!.bytes, bytes))
        .join('')
    },
    async fork({ signal, onProgress, prepared } = {}) {
      const selection = await environment.files()
      const copy = createEnvironment({
        artifact: { bytes, sha256 },
        disk: runtime,
        assets,
        mode,
        startup,
        cache,
        changes: selection,
        prepared,
        onProgress,
        signal,
      })
      try {
        await copy.start()
      } catch (error) {
        // The caller never receives this owner. Release its abort listener.
        await copy.dispose()
        throw error
      }
      return copy
    },
    restart: replace,
    reset: () => replace(),
    dispose() {
      if (closing) return closing
      closing = Promise.resolve().then(async () => {
        await starting?.catch(() => {})
        await guest?.dispose()
      })
      signal?.removeEventListener('abort', stop)
      life.abort()
      revoke()
      announce('disposed')
      listeners.clear()
      return closing
    },
  }
  signal?.addEventListener('abort', stop, { once: true })
  return environment
}
