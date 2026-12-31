import { digest } from '../../protocol/src/files.ts'
import {
  reviewMetadata,
  type ReviewMetadata,
} from '../../protocol/src/review.ts'
import {
  layerSpans,
  LAYER_COUNT,
  LAYER_MAGIC,
  LAYER_MAX,
  LAYER_MIN,
  LAYER_RECORD,
  type LayerSpan,
} from '../../protocol/src/review-layer.ts'
import { exactBytes, hex } from './review-cache.ts'

type Part = LayerSpan & { hash: string; key: string; hit?: boolean }
const namespace = '/.potty/review-public/'
const maxBytes = 64 * 1024 * 1024
const encoder = new TextEncoder()
const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
function limit(signal: AbortSignal | undefined, ms: number) {
  const timeout = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

// Cache Storage has no cancellation primitive. Bound the wait and leave
// already-submitted writes to the browser. Only verified bytes reach put.
async function storage<T>(pending: Promise<T>, signal: AbortSignal) {
  let abort!: () => void
  const stop = new Promise<undefined>((resolve) => {
    abort = () => resolve(undefined)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([pending.catch(() => undefined), stop])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

async function each(parts: Part[], apply: (part: Part) => Promise<void>) {
  const queue = parts.values()
  async function next() {
    for (const part of queue) await apply(part)
  }
  await Promise.all(Array.from({ length: Math.min(4, parts.length) }, next))
}

function request(
  id: string,
  suffix: 'layers' | 'bin',
  signal: AbortSignal,
  expiresAt: number,
  range?: string,
) {
  signal.throwIfAborted()
  if (Date.now() >= expiresAt) throw Error('This review has expired')
  return fetch('/reviews/' + id + '.' + suffix, {
    credentials: 'omit',
    mode: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    headers: range ? { Range: range } : undefined,
    signal,
  })
}

function invalid(response: Response): never {
  void response.body?.cancel().catch(() => {})
  throw Error('Unsupported public review response')
}

async function index(
  id: string,
  metadata: ReviewMetadata,
  signal: AbortSignal,
) {
  const res = await request(id, 'layers', signal, metadata.expiresAt)
  if (res.status !== 200 || !res.body) invalid(res)
  const data = new Uint8Array((1 + LAYER_COUNT) * LAYER_RECORD)
  const reader = res.body.getReader()
  const cancel = () => {
    void reader.cancel().catch(() => {})
  }
  let length = 0
  signal.addEventListener('abort', cancel, { once: true })
  try {
    while (true) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      if (done) break
      if (value.length > data.length - length) {
        cancel()
        throw Error('Oversized layer index')
      }
      data.set(value, length)
      length += value.length
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
  signal.throwIfAborted()
  if (
    length < LAYER_RECORD * 2 ||
    length % LAYER_RECORD ||
    !encoder.encode(LAYER_MAGIC).every((b, i) => data[i] === b) ||
    toHex(data.subarray(8, LAYER_RECORD)) !== id
  )
    throw Error('Wrong layer index')
  const root =
    location.origin +
    namespace +
    (await digest(encoder.encode(metadata.repository))) +
    '/'
  const parts: Part[] = []
  const view = new DataView(data.buffer)
  let end = 0
  for (let offset = LAYER_RECORD; offset < length; offset += LAYER_RECORD) {
    const start = view.getUint32(offset),
      size = view.getUint32(offset + 4)
    if (
      start < end ||
      size < LAYER_MIN ||
      size > LAYER_MAX ||
      start + size > metadata.bytes
    )
      throw Error('Invalid public layer range')
    end = start + size
    const hash = toHex(data.subarray(offset + 8, offset + LAYER_RECORD))
    parts.push({ start, size, hash, key: root + size + '/' + hash })
  }
  return parts
}

// Aggregate adjacent hits. Keep at most seven cached runs, so even a
// fragmented or hostile index needs no more than eight HTTP requests.
function gaps(parts: Part[], total: number) {
  const runs: LayerSpan[] = []
  for (const { start, size, hit } of parts) {
    if (!hit) continue
    const last = runs.at(-1)
    if (last && last.start + last.size === start) last.size += size
    else runs.push({ start, size })
  }
  const retained = runs
    .sort((a, b) => b.size - a.size)
    .slice(0, 7)
    .sort((a, b) => a.start - b.start)
  let offset = 0
  const result: LayerSpan[] = []
  for (const { start, size } of retained) {
    if (start > offset) result.push({ start: offset, size: start - offset })
    offset = start + size
  }
  if (offset < total) result.push({ start: offset, size: total - offset })
  return result
}

async function assemble(
  cache: Cache,
  parts: Part[],
  id: string,
  { bytes: size, expiresAt }: ReviewMetadata,
  signal: AbortSignal,
) {
  const reads = limit(signal, 2500)
  let result: Uint8Array<ArrayBuffer> | undefined
  await each(parts, async (part) => {
    if (reads.aborted) return
    const response = await storage(cache.match(part.key), reads)
    if (!response) return
    const bytes = await exactBytes(response, part.size, reads).catch(
      () => undefined,
    )
    if (!bytes || (await digest(bytes)) !== part.hash) return
    result ??= new Uint8Array(size)
    result.set(bytes, part.start)
    part.hit = true
  })
  for (const gap of gaps(parts, size)) {
    const end = gap.start + gap.size - 1
    const range =
      gap.size === size ? undefined : 'bytes=' + gap.start + '-' + end
    const response = await request(id, 'bin', signal, expiresAt, range)
    // Static hosts may ignore Range. Use that single complete response.
    if (response.status === 200) return exactBytes(response, size, signal)
    if (
      !range ||
      response.status !== 206 ||
      response.headers.get('content-range') !==
        'bytes ' + gap.start + '-' + end + '/' + size
    )
      invalid(response)
    result!.set(await exactBytes(response, gap.size, signal), gap.start)
  }
  return result!
}

async function trim(cache: Cache, signal: AbortSignal) {
  const keys = await storage(cache.keys(), signal)
  if (!keys) return
  const prefix = location.origin + namespace
  let remaining = maxBytes,
    count = LAYER_COUNT
  for (let i = keys.length - 1; i >= 0 && !signal.aborted; i--) {
    const request = keys[i]!
    if (!request.url.startsWith(prefix)) continue
    const match = /^[a-f0-9]{64}\/(\d{1,7})\/[a-f0-9]{64}$/.exec(
      request.url.slice(prefix.length),
    )
    if (!match) continue
    remaining -= Number(match[1])
    if (--count < 0 || remaining < 0)
      await storage(cache.delete(request), signal)
  }
}

/** Optional fast path, called only after a fresh metadata download. A miss
 * leaves the existing authenticated full-download path in control. */
export async function tryPublicLayer(
  id: string,
  value: ReviewMetadata,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer> | undefined> {
  signal?.throwIfAborted()
  const metadata = reviewMetadata(value)
  if (
    metadata.visibility !== 'public' ||
    metadata.bytes < LAYER_MIN ||
    !hex(id) ||
    (await digest(encoder.encode(JSON.stringify(metadata)))) !== id
  )
    return
  const deadline = limit(
    signal,
    Math.max(0, Math.min(90000, metadata.expiresAt - Date.now())),
  )
  try {
    deadline.throwIfAborted()
    reviewMetadata(metadata)
    const cache = await storage(
      caches.open('potty-review-public-v1'),
      limit(deadline, 1500),
    )
    if (!cache) throw Error('Public cache unavailable')
    const parts = await index(id, metadata, limit(deadline, 4000))
    reviewMetadata(metadata)
    const bytes = await assemble(cache, parts, id, metadata, deadline)
    if ((await digest(bytes)) !== metadata.digest)
      throw Error('Review artifact digest mismatch')
    const spans = layerSpans(bytes)
    if (spans.length !== parts.length) throw Error('Wrong layer count')
    for (const [i, part] of parts.entries()) {
      deadline.throwIfAborted()
      const { start, size } = spans[i]!
      if (
        part.start !== start ||
        part.size !== size ||
        (await digest(bytes.subarray(start, start + size))) !== part.hash
      )
        throw Error('Layer content mismatch')
    }
    // Never let an index alone authorize caching arbitrary spans.
    reviewMetadata(metadata)
    deadline.throwIfAborted()
    const writes = limit(deadline, 1500)
    await each(parts, async (part) => {
      if (!part.hit && !writes.aborted && Date.now() < metadata.expiresAt) {
        const body = new Response(
          bytes.subarray(part.start, part.start + part.size),
        )
        await storage(cache.put(part.key, body), writes)
      }
    })
    await trim(cache, limit(deadline, 1000))
    signal?.throwIfAborted()
    reviewMetadata(metadata)
    return bytes
  } catch {
    signal?.throwIfAborted()
    reviewMetadata(metadata)
    return
  }
}
