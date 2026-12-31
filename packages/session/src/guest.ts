import { imageReader } from '../../protocol/src/images.ts'
import { isChallenge, isStatus, record } from '../../netbird/src/replies.ts'
import {
  reviewSteps,
  type ReviewStep,
  type ReviewGuest,
  type ReviewInput,
  type PreparedRuntime,
} from './review-types.ts'
export type {
  ReviewGuest,
  ReviewInput,
  ReviewDisk,
  PreparedRuntime,
  RuntimeTarget,
  RuntimePreparation,
} from './review-types.ts'
import { claim, runtimeTarget } from './review-prepare.ts'
export { prepareRuntime, runtimeTarget } from './review-prepare.ts'
import { parseReview } from '../../protocol/src/review.ts'
import { CommandController } from './command-shell.ts'
import { isEvent, replies } from './replies.ts'
import type { GuestCalls, GuestRequest, GuestResults } from './types.ts'
import { forgetIdentity as forget } from '../../netbird/src/identity.ts'
import {
  sessions,
  type Action,
  type Listener,
  type Workspace,
  type TerminalView,
} from './index.ts'
import { guestOptions } from './options.ts'
import {
  validatePaths,
  validateRecipe,
  validateFiles,
} from '../../protocol/src/files.ts'
import type {
  Enrollment,
  NetbirdStatus,
  DeviceChallenge,
} from '../dist/netbird.mjs'
export type {
  Enrollment,
  NetbirdStatus,
  DeviceChallenge,
} from '../dist/netbird.mjs'
export const forgetIdentity: (options: {
  name: string
  managementURL?: string
}) => Promise<void> = forget
export type WorkFile = { path: string; bytes: Uint8Array }
export type GuestRecipeResult = { exitCode: number; stdout: Uint8Array }
export interface GuestOptions {
  /** Offline by default. Supply trusted runtime metadata separately from PR output. */
  review?: ReviewInput
  /** A one-use fresh runtime matching this offline guest. */
  prepared?: PreparedRuntime
  /** Optional startup and restore stages for the trusted host. */
  onReviewProgress?: (step: ReviewStep) => void
  /** Cancel a pending startup. Dispose the workspace once it has started. */
  signal?: AbortSignal
  onNetbirdAuth?: (request: DeviceChallenge) => void
  assets?: string
  /** Seed /work on the offline built-in guest. An empty array starts a new project. */
  workFiles?: WorkFile[]
  /** A range-readable URL or a small image downloaded and verified before enrollment. */
  distro?: string | { url: string; sha256: string }
  tools?: Array<{ name: string; url: string; sha256: string }>
  /** Initial grid for new guest PTYs, before the first frame. Defaults to 80×24. */
  initialSize?: { cols: number; rows: number }
  memoryMiB?: number
  /** Maximum concurrent sessions, 1–8. Defaults to four. */
  sessionLimit?: number
  network?:
    | { kind: 'direct'; endpoint: string }
    | { kind: 'gateway'; endpoint?: string; token: string }
  /** Requires the optional Iroh assets. One paired peer and one TCP port. */
  iroh?: { mode: 'publish' | 'dial'; relay: string; port: number }
  /**
   * Experimental. Unpack one verified .tar.gz bundle in an offline guest, start
   * its HTTP server on guest loopback and keep a checkpoint for resets.
   */
  app?: {
    url: string
    sha256: string
    argv: string[]
    port: number
    /** Optional [offset, length] byte ranges in a content-named disk image. */
    prefetch?: { sha256: string; bytes: number; ranges: [number, number][] }
  }
  /** Requires the optional NetBird assets. */
  netbird?: Enrollment & { publish?: { port: number; guestPort: number }[] }
  internet?: { hosts: string[] }
  proxy?: { url: string; hosts: string[] }
}
export interface GuestWorkspace extends Workspace {
  /** Ends on worker termination, before any terminal error callbacks. */
  readonly stopped: AbortSignal
  /** Lower-level service ports for independent SDK hosts. */
  review?: ReviewGuest
  /** An ephemeral endpoint. Verify the remote ID before pairing. */
  iroh?: { readonly id: string; pair(id: string): Promise<void> }
  /** Present when the guest was started with an app bundle. */
  app?: {
    /** Give one preview access to the app's port. Transfers the message port. */
    serve(port: MessagePort): Promise<void>
    /** Restore the first ready state. Ends guest sessions and revokes existing
     * preview ports. Call serve with a fresh port after the reset completes. */
    reset(): Promise<void>
  }
  /** Read just the selected relative paths from a guest started with workFiles. */
  readWorkFiles?(paths: string[]): Promise<WorkFile[]>
  /** Change admission without ending existing sessions. */
  setSessionLimit(limit: number): Promise<number>
  /** Choose a distributed exit, or pass null to stop public access. */
  selectNetbirdExit?(id: string | null): Promise<void>
  /** Reports the latest guest ping without sending another. */
  netbirdStatus?(): Promise<NetbirdStatus>
  onNetbirdStatus?(listener: (status: NetbirdStatus | null) => void): () => void
}

export type CommandShellOptions = Pick<
  GuestOptions,
  'assets' | 'signal' | 'initialSize' | 'memoryMiB'
>
export type CommandOptions = {
  /** Request a bounded PTY interval. This may include echoed input or background writers. */
  capture?: true
  /** Includes delivery and execution. Defaults to five minutes. Expiry ends this guest. */
  timeoutMs?: number
}
export type CommandOutput =
  | { kind: 'text'; scope: 'pty'; text: string; truncated: boolean }
  | {
      kind: 'unavailable'
      reason: 'disabled' | 'nonlinear' | 'ambiguous' | 'unknown'
    }
/** Shell reports are forgeable. Never use them as execution receipts. */
type CommandMetadata = {
  id: string
  durationMs: number
} & (
  | {
      source: 'shell'
      outcome: 'succeeded' | 'failed' | 'interrupted'
      exitCode: number
      cwd: string
    }
  | { source: 'unknown'; outcome: 'unknown'; exitCode: null; cwd: null }
)
export type CommandResult = CommandMetadata & { output: CommandOutput }
export type CommandEvent =
  | { type: 'started'; id: string; source: 'shell' }
  | ({ type: 'completed' } & CommandMetadata)
export interface CommandShell {
  /** A borrowed view of the one PTY. Unsubscribe to switch renderers. */
  readonly terminal: TerminalView
  /** At most one outstanding command. No automatic retries. */
  run(script: string, options?: CommandOptions): Promise<CommandResult>
  /** Request Ctrl+C for a started command. Acceptance does not guarantee delivery. */
  interrupt(): boolean
  /** Events contain metadata only. Only run() returns requested output. */
  onCommand(listener: (event: CommandEvent) => void): () => void
  /** Revoke input and stop the dedicated offline guest. */
  dispose(): Promise<void>
}

/** Experimental. One persistent interactive shell on the built-in offline image. */
export async function createCommandShell(
  options: CommandShellOptions = {},
): Promise<CommandShell> {
  const { assets, initialSize, memoryMiB, signal, ...extra } = options
  if (Object.keys(extra).length)
    throw Error('Unsupported offline shell options')
  return startWorker(
    { assets, initialSize, memoryMiB, signal, workFiles: [], sessionLimit: 1 },
    undefined,
    true,
  )
}

export async function createGuest(
  options?: GuestOptions,
): Promise<GuestWorkspace> {
  return startWorker(options)
}

/** Run a reviewed recipe offline. The filter recipe executes the supplied shell script. */
export async function runGuestRecipe(
  recipe: 'cmp' | 'sort' | 'filter',
  files: WorkFile[],
  { assets, signal }: Pick<GuestOptions, 'assets' | 'signal'> = {},
): Promise<GuestRecipeResult> {
  validateRecipe(recipe, files)
  return startWorker({ assets, signal }, { recipe, files })
}

type Recipe = { recipe: 'cmp' | 'sort' | 'filter'; files: WorkFile[] }
// postMessage would clone the entire backing buffer of a selected subarray.
function selectedBytes(files: WorkFile[]) {
  return files.map(({ path, bytes }) => ({
    path,
    bytes: new Uint8Array(bytes),
  }))
}

// A dedicated module worker owns the guest, PTYs, VT parsing and all screen state.
function startWorker(options?: GuestOptions): Promise<GuestWorkspace>
function startWorker(
  options: GuestOptions,
  run: Recipe,
): Promise<GuestRecipeResult>
function startWorker(
  options: GuestOptions,
  run: undefined,
  commandShell: true,
): Promise<CommandShell>
async function startWorker(
  options?: GuestOptions,
  run?: Recipe,
  commandShell = false,
) {
  const commands = commandShell ? new CommandController() : undefined
  const config = guestOptions(options, location.origin)
  const hasNetbird = !!config.netbird
  const hasApp = !!config.app
  const hasReview = !!config.review
  const progress = options?.onReviewProgress
  if (progress !== undefined && (!hasReview || typeof progress !== 'function'))
    throw Error('Expected review progress callback')
  const signal = options?.signal
  const onAuth = options?.onNetbirdAuth
  if (config.netbird?.deviceLogin && typeof onAuth !== 'function')
    throw Error('Device login requires onNetbirdAuth')
  signal?.throwIfAborted()
  function launch() {
    if (options?.prepared !== undefined) {
      const review = config.review
      if (!review || review.egress || run || commandShell)
        throw Error('A prepared runtime needs an offline review')
      const target = runtimeTarget(
        parseReview(review.bytes).manifest,
        review.mode,
      )
      if (!target) throw Error('Unsupported prepared runtime')
      return claim(options.prepared, {
        target,
        assets: config.assets,
        disk: review.disk,
        cache: review.cache ?? true,
      })
    }
    return new Worker(new URL('worker.mjs', config.assets), { type: 'module' })
  }
  const worker = launch()
  const stopped = new AbortController()
  let next = 0

  let failure: Error | undefined

  const pending: Map<
    number,
    { key?: number; resolve(value: unknown): void; reject(error: Error): void }
  > = new Map()

  const listeners: Map<number, Listener> = new Map()
  const pictures = new Map<number, ReturnType<typeof imageReader>>()

  const subscriptions: Set<(status: NetbirdStatus | null) => void> = new Set()

  function stop(error: Error) {
    if (failure) return
    failure = error
    // Error handlers may send input to another viewer or throw. Revoke
    // every viewer first and deliver the terminal error independently.
    const viewers = [...listeners.values()]
    listeners.clear()
    pictures.clear()
    subscriptions.clear()
    worker.terminate()
    stopped.abort()
    for (const p of pending.values()) p.reject(error)
    pending.clear()
    for (const receive of viewers) {
      try {
        receive({ type: 'error', message: error.message })
      } catch {}
    }
  }
  worker.onerror = (e) =>
    stop(Error(e.message || 'Could not load Potty worker'))
  const invalid = () => stop(Error('Invalid worker message'))
  worker.onmessageerror = invalid
  worker.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (failure) return
    if (!record(data)) return invalid()
    const { request, value, error, key, event, networkStatus, auth } = data
    if (data.reviewStep !== undefined) {
      if (
        !hasReview ||
        Object.keys(data).length !== 1 ||
        !reviewSteps.includes(data.reviewStep as ReviewStep)
      )
        return invalid()
      try {
        progress?.(data.reviewStep as ReviewStep)
      } catch {}
      return
    }
    if (data.commandStarted !== undefined) {
      if (!commands?.started(data.commandStarted)) invalid()
      return
    }
    if (auth !== undefined) {
      if (!onAuth || !isChallenge(auth)) return invalid()
      try {
        onAuth(auth)
      } catch {
        stop(Error('Device login cancelled'))
      }
      return
    }
    if (networkStatus !== undefined) {
      if (networkStatus !== null && !isStatus(networkStatus)) return invalid()
      for (const listener of subscriptions) {
        try {
          listener(networkStatus)
        } catch {}
      }
      return
    }
    if (event !== undefined) {
      if (typeof key !== 'number' || !Number.isSafeInteger(key))
        return invalid()
      if (record(event) && event.type === 'snapshot') {
        // A detached viewer can still have an in-flight delta. Never restore
        // it against the next attachment's cache or deliver it to a new owner.
        if (!pictures.has(key)) {
          // Check the envelope and text even if the image base has gone away.
          if (
            !record(event.snapshot) ||
            !isEvent({
              ...event,
              snapshot: { ...event.snapshot, graphics: undefined },
            })
          )
            return invalid()
          worker.postMessage({ method: 'ack', key })
          return
        }
        try {
          pictures.get(key)!.restore(event.snapshot)
        } catch {
          return invalid()
        }
      }
      if (!isEvent(event)) return invalid()
      const receive = listeners.get(key)
      if (event.type === 'error' || event.type === 'exit') {
        listeners.delete(key)
        pictures.delete(key)
      }
      // Listener code owns its event and may edit the discriminant or throw.
      // Keep worker flow control independent of the consumer's copy.
      const acknowledge = event.type === 'snapshot'
      try {
        receive?.(event)
      } finally {
        if (acknowledge) worker.postMessage({ method: 'ack', key })
      }
      return
    }
    if (
      typeof request !== 'number' ||
      !Number.isSafeInteger(request) ||
      (error !== undefined && typeof error !== 'string')
    )
      return invalid()
    const job = pending.get(request)
    if (!job) return
    pending.delete(request)
    if (error !== undefined) job.reject(Error(error))
    else job.resolve(value)
  }

  async function rpc<M extends keyof GuestCalls>(
    method: M,
    ...[key, payload]: GuestCalls[M]
  ): Promise<GuestResults[M]> {
    if (failure) throw failure
    // Each viewer releases once and the workspace disposes once. Ordinary
    // requests must not strand a controller by blocking those messages.
    if (
      pending.size >= 256 &&
      method !== 'detach' &&
      method !== 'dispose' &&
      method !== 'reviewReleasePort' &&
      method !== 'reviewSocketClose'
    )
      throw Error('Worker queue full')
    const request = ++next
    const value = await new Promise<unknown>((resolve, reject) => {
      pending.set(request, { key, resolve, reject })
      try {
        // A trusted embedding window can supply a port from another realm.
        // Transfer only the endpoint named by this operation. instanceof
        // checks against this window's MessagePort lose cross-window sockets.
        const call = { method, key, payload, request } as GuestRequest
        const transfer: MessagePort[] = []
        switch (call.method) {
          case 'serveApp':
            transfer.push(call.payload)
            break
          case 'reviewSocket':
          case 'reviewEgress':
          case 'reviewServe':
          case 'reviewServePort':
            transfer.push(call.payload.channel)
        }
        worker.postMessage(call, transfer)
      } catch (error) {
        pending.delete(request)
        reject(error)
      }
    })
    return replies[method](value)
  }
  let irohId: string | undefined
  const operation = run ? 'Guest recipe' : 'Guest startup'
  const cancel = () => stop(Error(operation + ' cancelled'))
  signal?.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(
    () => stop(Error(operation + ' timed out')),
    config.netbird?.deviceLogin
      ? 660000
      : config.tools.length || config.netbird || hasApp || config.review
        ? 180000
        : 60000,
  )
  try {
    if (run)
      return await rpc('recipe', 0, {
        recipe: run.recipe,
        files: selectedBytes(run.files),
        assets: config.assets,
      })
    if (config.workFiles) config.workFiles = selectedBytes(config.workFiles)
    const boot = rpc(
      'boot',
      0,
      commands ? { ...config, commandShell: true } : config,
    )
    // postMessage has cloned the enrollment into the disposable worker.
    config.netbird = undefined
    irohId = await boot
    if (!!config.iroh !== !!irohId) throw Error('Unexpected Iroh boot reply')
  } catch (e) {
    stop(e)
    throw e
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    if (run) stop(Error('Guest recipe finished'))
  }
  const provider = sessions({
    list: () => rpc('list'),
    async open(options, receive) {
      const key = ++next
      const { observe } = options
      listeners.set(key, receive)
      pictures.set(key, imageReader())
      let id
      try {
        id = await rpc('open', key, options)
      } catch (e) {
        listeners.delete(key)
        pictures.delete(key)
        throw e
      }
      // One outstanding input RPC per attachment. Count the in-flight action
      // in both limits and keep every press, release and resize in order.
      const queue: { event: Action; size: number; ordinal?: number }[] = []
      let bytes = 0
      let sending: Promise<void> | undefined
      let release: Promise<void> | undefined
      function close() {
        queue.length = 0
        pictures.delete(key)
        if (listeners.delete(key)) release = rpc('detach', key)
        return release
      }
      async function drain() {
        try {
          while (queue.length && listeners.has(key)) {
            const { event, size, ordinal } = queue[0]!
            if (ordinal !== undefined && ordinal !== commands?.active) {
              // No uncertain input crosses a command boundary. Drop this
              // contiguous batch before notifying a reentrant renderer.
              do {
                bytes -= queue.shift()!.size
              } while (queue[0]?.ordinal === ordinal)
              receive({
                type: 'notice',
                message: 'Command ended. Queued input discarded.',
              })
              continue
            }
            if (ordinal === undefined) await rpc('send', key, event)
            else if (await rpc('commandInput', key, { ordinal, event }))
              commands!.accepted(ordinal, event)
            else
              receive({
                type: 'notice',
                message: 'Command ended. Input discarded.',
              })
            queue.shift()
            bytes -= size
          }
          if (queue.length) throw Error('Guest input interrupted')
        } catch (error) {
          if (listeners.has(key)) {
            void close()?.catch(() => {})
            receive({ type: 'error', message: error.message })
          }
          throw error
        } finally {
          sending = undefined
          queue.length = 0
        }
      }
      async function detach() {
        // Bound the entire handoff. On timeout, post detach once and forget
        // only this viewer's requests. Late replies cannot restart the queue.
        const timer = setTimeout(() => {
          const error = Error(
            sending
              ? 'Detach timed out. Input delivery is unknown.'
              : 'Detach timed out.',
          )
          void close()?.catch(() => {})
          for (const [request, job] of pending) {
            if (job.key !== key) continue
            pending.delete(request)
            job.reject(error)
          }
        }, 4000)
        try {
          await (sending ? sending.finally(close) : close())
        } finally {
          clearTimeout(timer)
        }
      }
      return {
        id,
        detach,
        send(event) {
          if (!listeners.has(key) || observe) return false
          const copy = { ...event }
          const scoped =
            commands && copy.type !== 'resize' && copy.type !== 'scroll'
          const ordinal = scoped ? commands.active : undefined
          if (scoped && ordinal === undefined) return false
          const size = new TextEncoder().encode(JSON.stringify(copy)).length
          if (
            bytes + size > 65536 ||
            queue.length >= 512 ||
            pending.size >= 240
          ) {
            receive({ type: 'notice', message: 'Input queue full' })
            return false
          }
          bytes += size
          queue.push({ event: copy, size, ordinal })
          if (!sending) {
            sending = drain()
            // The listener receives failures. A concurrent detach also rejects.
            void sending.catch(() => {})
          }
          return true
        },
      }
    },
    dispose: () => rpc('dispose').catch(() => {}),
  })
  let closing: Promise<void> | undefined
  const workspace: GuestWorkspace = {
    ...provider,
    stopped: stopped.signal,
    setSessionLimit: (limit) => rpc('setSessionLimit', 0, limit),
    dispose() {
      if (closing) return closing
      // Include pending opens and viewer releases in the shutdown deadline.
      const error = Error('Guest closed')
      const timer = setTimeout(() => stop(error), 4500)
      closing = provider.dispose().finally(() => {
        clearTimeout(timer)
        stop(error)
      })
      return closing
    },
  }
  if (commands)
    return commands.connect(
      workspace,
      (payload) => rpc('command', 0, payload),
      stop,
      signal,
    )
  if (config.workFiles) {
    workspace.readWorkFiles = async (paths) => {
      validatePaths(paths)
      const requested = paths.slice()
      const files = await rpc('readWorkFiles', 0, requested)
      if (
        files.length !== requested.length ||
        files.some((f, i) => f.path !== requested[i])
      )
        throw Error('Unexpected guest file reply')
      return files
    }
  }
  if (config.review) {
    // Drop the input copy. Only the worker and the caller need to retain bytes.
    config.review = undefined
    let socketKey = 0
    workspace.review = {
      listPorts: () => rpc('reviewListPorts'),
      unavailableServices: () => rpc('reviewUnavailable'),
      servePort: (key, endpoint) => rpc('reviewServePort', key, endpoint),
      releasePort: (key) => rpc('reviewReleasePort', key),
      async webSocket(service, path, protocols, channel, signal) {
        signal.throwIfAborted()
        const key = ++socketKey
        const cancel = () => {
          void rpc('reviewSocketClose', key).catch(() => {})
        }
        signal.addEventListener('abort', cancel, { once: true })
        try {
          await rpc('reviewSocket', key, { service, path, protocols, channel })
        } finally {
          signal.removeEventListener('abort', cancel)
        }
      },
      attachEgress: (endpoint) => rpc('reviewEgress', 0, endpoint),
      serve: (service, channel) => rpc('reviewServe', 0, { service, channel }),
      reset: () => rpc('reviewReset'),
      restart: (service) => rpc('reviewRestart', 0, service),
      files: () => rpc('reviewFiles'),
      write: (path, bytes) => {
        validateFiles([{ path, bytes }])
        return rpc('reviewWrite', 0, { path, bytes: new Uint8Array(bytes) })
      },
    }
  }
  if (hasApp) {
    workspace.app = {
      serve: (port) => rpc('serveApp', 0, port),
      reset: () => rpc('resetApp'),
    }
  }
  if (irohId) {
    workspace.iroh = {
      id: irohId,
      pair: (id) => rpc('pairIroh', 0, id),
    }
  }
  if (hasNetbird) {
    workspace.selectNetbirdExit = (id) => rpc('selectNetbirdExit', 0, id)
    workspace.netbirdStatus = () => rpc('netbirdStatus')
    workspace.onNetbirdStatus = (listener) => {
      if (failure) throw failure
      subscriptions.add(listener)
      if (subscriptions.size === 1)
        void rpc('observeNetbird', 0, true).catch(() => {})
      return () => {
        if (subscriptions.delete(listener) && subscriptions.size === 0)
          void rpc('observeNetbird', 0, false).catch(() => {})
      }
    }
  }
  return workspace
}
