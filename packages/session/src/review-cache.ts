import { digest } from '../../protocol/src/files.ts'

export function hex(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

/** The limit applies after transfer decompression, including chunked replies. */
export async function exactBytes(
  response: Response,
  size: number,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  signal?.throwIfAborted()
  if (!response.body || !response.ok) throw Error('Missing asset')
  const target = new Uint8Array(size)
  let offset = 0
  const reader = response.body.getReader()
  const abort = () => {
    void reader.cancel(signal?.reason).catch(() => {})
  }
  signal?.addEventListener('abort', abort, { once: true })
  try {
    for (;;) {
      const { value: chunk, done } = await reader.read()
      signal?.throwIfAborted()
      if (done) break
      if (chunk.length > size - offset) {
        // A cloned stream can wait for its other reader when cancelled.
        // Never block verification or fallback on that reader.
        void reader.cancel().catch(() => {})
        throw Error('Asset exceeds expected size')
      }
      target.set(chunk, offset)
      offset += chunk.length
    }
  } finally {
    signal?.removeEventListener('abort', abort)
    reader.releaseLock()
  }
  if (offset !== size) throw Error('Truncated asset')
  return target
}

export async function runtimeStore(enabled = true): Promise<Cache | undefined> {
  if (!enabled) return
  try {
    return await caches.open('potty-runtime-v1')
  } catch {
    return
  }
}

// CacheStorage enumerates entries in insertion order. Trim only keys in
// our two public, content-addressed namespaces. Ignore unavailable storage.
export async function trimRuntime(cache: Cache) {
  try {
    const keys = await cache.keys()
    let modules = 4,
      blocks = 512
    for (let i = keys.length - 1; i >= 0; i--) {
      const request = keys[i]!
      const kind = /^\/\.potty\/(modules|blocks)\/[a-f0-9]{64}$/.exec(
        new URL(request.url).pathname,
      )?.[1]
      if (kind && (kind === 'modules' ? --modules : --blocks) < 0)
        await cache.delete(request)
    }
  } catch {}
}

export async function installedWasm({
  url,
  expected,
  size,
  cache = true,
}: {
  url: string
  expected: string
  size: number
  cache?: boolean
}) {
  const source = new URL(url)
  if (
    !['http:', 'https:'].includes(source.protocol) ||
    source.username ||
    source.password ||
    source.search ||
    source.hash ||
    !/\/(unkernel|ghostty)\.wasm$/.test(source.pathname) ||
    !hex(expected) ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > 16 * 1024 * 1024
  )
    throw Error('Invalid installed WASM asset')
  const key = new URL('/.potty/modules/' + expected, source).href
  const store = await runtimeStore(cache)
  if (store) {
    const hit = await store.match(key).catch(() => undefined)
    if (hit) {
      const bytes = await exactBytes(hit, size).catch(() => undefined)
      if (bytes && (await digest(bytes)) === expected) return bytes
      await store.delete(key).catch(() => {})
    }
  }
  const response = await fetch(url, {
    credentials: 'omit',
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(60000),
  })
  const bytes = await exactBytes(response, size)
  if ((await digest(bytes)) !== expected)
    throw Error('Installed WASM digest mismatch')
  if (store) {
    // Do not block kernel startup on a potentially slow storage write.
    void store
      .put(key, new Response(bytes))
      .then(() => trimRuntime(store))
      .catch(() => {})
  }
  return bytes
}
