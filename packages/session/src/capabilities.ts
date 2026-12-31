/** Browser features the current window needs before an attempted review.
 * Checking presence neither grants a permission nor reserves a resource. */
export type ReviewRequirement =
  | 'window'
  | 'secure-context'
  | 'web-crypto'
  | 'message-channel'
  | 'streams'
  | 'async-api'
  | 'worker'
  | 'jspi'
  | 'service-worker'

export interface ReviewCapabilities {
  /** Browser APIs for starting the local worker and guest. */
  readonly execution: boolean
  /** Browser APIs for a display backed by any HTTP provider. */
  readonly display: boolean
  readonly uploads: 'native' | 'bounded-fetch' | 'unavailable'
  /** API presence only. A cache operation can still fail or be evicted. */
  readonly cacheStorage: boolean
  readonly missing: readonly ReviewRequirement[]
}

function available(read: () => boolean) {
  try {
    return read()
  } catch {
    // An embedding policy can deny even a property read.
    return false
  }
}

/** Check the host window without starting the SDK, performing I/O or
 * importing a worker. For a detached editor pass its own trusted window. */
export function reviewCapabilities(
  scope: typeof globalThis = globalThis,
): ReviewCapabilities {
  const missing: ReviewRequirement[] = []
  function requireAPI(name: ReviewRequirement, test: () => boolean) {
    const ok = available(test)
    if (!ok) missing.push(name)
    return ok
  }
  requireAPI(
    'window',
    () => typeof scope.document?.createElement === 'function',
  )
  requireAPI('secure-context', () => scope.isSecureContext === true)
  requireAPI(
    'web-crypto',
    () =>
      typeof scope.crypto?.subtle?.digest === 'function' &&
      typeof scope.crypto.randomUUID === 'function',
  )
  requireAPI(
    'message-channel',
    () => typeof scope.MessageChannel === 'function',
  )
  const streams = requireAPI(
    'streams',
    () =>
      !!scope.Request?.prototype &&
      'body' in scope.Response.prototype &&
      typeof scope.ReadableStream === 'function' &&
      typeof scope.fetch === 'function',
  )
  requireAPI(
    'async-api',
    () =>
      typeof scope.Promise?.withResolvers === 'function' &&
      typeof scope.AbortSignal?.any === 'function' &&
      typeof scope.AbortSignal.timeout === 'function',
  )
  const shared = !missing.length
  const worker = requireAPI('worker', () => typeof scope.Worker === 'function')
  const jspi = requireAPI('jspi', () => {
    const wasm = scope.WebAssembly
    return (
      !!wasm &&
      'promising' in wasm &&
      typeof wasm.promising === 'function' &&
      'Suspending' in wasm &&
      typeof wasm.Suspending === 'function'
    )
  })
  const displays = requireAPI(
    'service-worker',
    () => typeof scope.navigator?.serviceWorker?.register === 'function',
  )
  return {
    execution: shared && worker && jspi,
    display: shared && displays,
    uploads: !streams
      ? 'unavailable'
      : available(() => 'body' in scope.Request.prototype)
        ? 'native'
        : 'bounded-fetch',
    cacheStorage: available(() => typeof scope.caches?.open === 'function'),
    missing,
  }
}
