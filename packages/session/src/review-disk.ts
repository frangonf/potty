import { digest } from '../../protocol/src/files.ts'
import { IMAGE_REQUEST, IMAGE_BLOCK } from './app-limits.ts'
import type { ReviewDisk } from './review-types.ts'

import { exactBytes, hex, runtimeStore, trimRuntime } from './review-cache.ts'
export { exactBytes, hex }
const budgetBytes = 64 * 1024 * 1024

function validateSegments(input: ReviewDisk, local: (url: string) => string) {
  if (input.segments === undefined) return
  const { kernel, image, memoryMiB, parts } = input.segments
  if (
    input.template !== undefined ||
    !hex(kernel) ||
    !hex(image) ||
    !Number.isInteger(memoryMiB) ||
    memoryMiB < 256 ||
    memoryMiB > 1024 ||
    !Array.isArray(parts) ||
    !parts.length ||
    parts.length > 16
  )
    throw Error('Invalid review segments')
  let cursor = 0
  const checked: typeof parts = []
  for (const { url, bytes, sha256, count } of parts) {
    if (
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > input.prefetch.length - cursor ||
      typeof url !== 'string' ||
      !hex(sha256) ||
      new URL(url, 'https://installer.invalid').pathname !==
        '/' + sha256 + '.pack' ||
      !Number.isSafeInteger(bytes) ||
      bytes < IMAGE_BLOCK ||
      bytes > 8 * 1024 * 1024
    )
      throw Error('Invalid review segment')
    let expected = 0
    for (let i = 0; i < count; i++)
      expected += input.ranges[input.prefetch[cursor++]!]![0]
    if (bytes !== expected) throw Error('Incorrect segment size')
    checked.push({ url: local(url), bytes, sha256, count })
  }
  if (cursor !== input.prefetch.length)
    throw Error('Incomplete review segments')
  return { kernel, image, memoryMiB, parts: checked }
}

export function validateDisk(
  input: ReviewDisk,
  local: (url: string) => string,
): ReviewDisk {
  if (
    !input ||
    typeof input.url !== 'string' ||
    !hex(input.sha256) ||
    !Number.isSafeInteger(input.bytes) ||
    input.bytes < IMAGE_BLOCK ||
    input.bytes > 1024 * 1024 * 1024 ||
    !Array.isArray(input.ranges) ||
    !input.ranges.length ||
    input.ranges.length > 4096 ||
    !Array.isArray(input.prefetch) ||
    input.prefetch.length > 512
  )
    throw Error('Invalid review image')
  let size = 0
  for (const entry of input.ranges) {
    if (
      !Array.isArray(entry) ||
      entry.length !== 2 ||
      !hex(entry[1]) ||
      !Number.isInteger(entry[0]) ||
      entry[0] < IMAGE_BLOCK ||
      entry[0] > IMAGE_REQUEST ||
      entry[0] % IMAGE_BLOCK
    )
      throw Error('Invalid review image range')
    size += entry[0]
  }
  let budget = budgetBytes
  for (const index of input.prefetch) {
    if (!Number.isInteger(index) || index < 0 || index >= input.ranges.length)
      throw Error('Invalid review prefetch')
    budget -= input.ranges[index]![0]
  }
  if (
    size !== input.bytes ||
    budget < 0 ||
    new Set(input.prefetch).size !== input.prefetch.length
  )
    throw Error('Invalid review image plan')
  let pack: ReviewDisk['template']
  if (input.template !== undefined) {
    const { url, bytes, sha256, kernel, image, memoryMiB } = input.template
    if (
      typeof url !== 'string' ||
      !Number.isSafeInteger(bytes) ||
      bytes < IMAGE_BLOCK ||
      bytes > budgetBytes ||
      !hex(sha256) ||
      !hex(kernel) ||
      !hex(image) ||
      !Number.isInteger(memoryMiB) ||
      memoryMiB < 256 ||
      memoryMiB > 1024
    )
      throw Error('Invalid review startup pack')
    pack = { url: local(url), bytes, sha256, kernel, image, memoryMiB }
  }
  const segments = validateSegments(input, local)
  return {
    ...(pack ? { template: pack } : {}),
    ...(segments ? { segments } : {}),
    url: local(input.url),
    bytes: size,
    sha256: input.sha256,
    ranges: input.ranges.map(([n, d]) => [n, d]),
    prefetch: input.prefetch.slice(),
  }
}

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

type DiskOptions = { cache?: boolean; prefetch?: boolean }
export type LoadPack = (
  size: number,
  index: number,
  signal: AbortSignal,
) => Promise<Uint8Array>
export function openReviewDisk(
  plan: ReviewDisk,
  { cache = true, prefetch = true }: DiskOptions = {},
) {
  const stats = { networkBytes: 0, cacheBytes: 0, reads: 0 }
  let transfers = new AbortController()
  let warming = true
  const starts: number[] = []
  let total = 0
  for (const [length] of plan.ranges) {
    starts.push(total)
    total += length
  }
  // Only public runtime image blocks go into Cache Storage. Keys are stable
  // across commits, including a newer image with byte-identical blocks.
  const store = runtimeStore(cache)
  let written = 0
  function save(disk: Cache, key: string, bytes: Uint8Array<ArrayBuffer>) {
    void disk
      .put(key, new Response(bytes))
      .then(() => {
        if (++written % 32 === 0) return trimRuntime(disk)
      })
      .catch(() => {})
  }
  void store.then((cache) => cache && trimRuntime(cache))
  async function fetchPart(index: number): Promise<Uint8Array> {
    const lifetime = transfers.signal
    const [size, expected] = plan.ranges[index]!
    const start = starts[index]!
    const key = new URL('/.potty/blocks/' + expected, plan.url).href
    const disk = await store
    if (disk) {
      const response = await disk.match(key).catch(() => undefined)
      if (response) {
        const bytes = await exactBytes(response, size, lifetime).catch(
          () => undefined,
        )
        lifetime.throwIfAborted()
        if (bytes && (await digest(bytes)) === expected) {
          stats.cacheBytes += size
          return bytes
        }
        await disk.delete(key).catch(() => {})
      }
    }
    lifetime.throwIfAborted()
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(30000)])
    const bytes = await transfer(start, size, signal)
    if ((await digest(bytes)) !== expected)
      throw Error('Review image digest mismatch')
    stats.networkBytes += size
    if (disk) save(disk, key, bytes)
    return bytes
  }

  // The guest sees a failed read as a disk error. Retry a dropped connection
  // or a server failure twice, within the deadline of the whole read. A wrong
  // range or digest is never retried.
  async function transfer(start: number, size: number, signal: AbortSignal) {
    const end = start + size - 1
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetch(plan.url, {
          credentials: 'omit',
          mode: 'same-origin',
          redirect: 'error',
          headers: { Range: 'bytes=' + start + '-' + end },
          signal,
        })
        if (
          response.status === 206 &&
          response.headers.get('content-range') ===
            'bytes ' + start + '-' + end + '/' + plan.bytes
        )
          return await exactBytes(response, size, signal)
        void response.body?.cancel().catch(() => {})
        if (response.status < 500) attempt = 2
        throw Error('Image host must serve exact byte ranges')
      } catch (error) {
        if (signal.aborted || attempt === 2) throw error
      }
      await pause(250 * 4 ** attempt, signal)
    }
  }

  const pending = new Map<number, Promise<Uint8Array>>()
  const loaded = new Map<number, Uint8Array>()
  let retained = 0
  function remember(index: number, bytes: Uint8Array) {
    retained -= loaded.get(index)?.length ?? 0
    loaded.delete(index)
    while (retained + bytes.length > budgetBytes) {
      const oldest = loaded.keys().next().value!
      retained -= loaded.get(oldest)!.length
      loaded.delete(oldest)
    }
    retained += bytes.length
    loaded.set(index, bytes)
    return bytes
  }
  function part(index: number) {
    const value = loaded.get(index)
    if (value) {
      loaded.delete(index)
      loaded.set(index, value)
      return value
    }
    const current = pending.get(index)
    if (current) return current
    const task: Promise<Uint8Array> = fetchPart(index)
      .then((bytes) => remember(index, bytes))
      .finally(() => {
        if (pending.get(index) === task) pending.delete(index)
      })
    pending.set(index, task)
    return task
  }
  function schedule() {
    const queue = plan.prefetch.values()
    async function warm() {
      for (const index of queue) {
        if (!warming) return
        await part(index)
      }
    }
    // A speculative failure may be retried on demand, with the same digest.
    for (let i = 0; i < 4; i++) void warm().catch(() => {})
  }
  // A read waits only for its own independently verified segment. Resolve
  // all remaining gates on failure so ordinary range reads can take over.
  const waiting = new Map<number, PromiseWithResolvers<void>>()
  let priming = false
  async function prime(load: LoadPack) {
    const first = plan.prefetch[0]
    if (first === undefined) return false
    const signal = AbortSignal.any([
      transfers.signal,
      AbortSignal.timeout(30000),
    ])
    const disk = await store
    const key = (i: number) =>
      new URL('/.potty/blocks/' + plan.ranges[i]![1], plan.url).href
    // Prefer normal verified cache reads when this image has been used before.
    // The presence check alone never authorizes a block.
    if (disk) {
      const hit = await disk.match(key(first)).catch(() => undefined)
      if (hit) {
        void hit.body?.cancel().catch(() => {})
        return false
      }
    }
    const groups = plan.segments?.parts ?? [{ count: plan.prefetch.length }]
    let start = 0
    for (const [index, { count }] of groups.entries()) {
      signal.throwIfAborted()
      const indices = plan.prefetch.slice(start, start + count)
      const size = indices.reduce((sum, i) => sum + plan.ranges[i]![0], 0)
      const bytes = await load(size, index, signal)
      signal.throwIfAborted()
      if (!(await install(indices, bytes, size))) return false
      start += count
      for (const i of indices) {
        waiting.get(i)?.resolve()
        waiting.delete(i)
      }
    }
    return true

    async function install(indices: number[], bytes: Uint8Array, size: number) {
      if (bytes.length !== size) return false
      const parts = new Map<number, Uint8Array<ArrayBuffer>>()
      let offset = 0
      for (const index of indices) {
        const [length, expected] = plan.ranges[index]!
        // Separate backing stores let each evicted block release its memory.
        const block = new Uint8Array(bytes.subarray(offset, offset + length))
        if ((await digest(block)) !== expected) return false
        parts.set(index, block)
        offset += length
      }
      // Verify every range in this segment before installing the first one.
      signal.throwIfAborted()
      for (const [index, block] of parts) {
        remember(index, block)
        if (disk) save(disk, key(index), block)
      }
      stats.networkBytes += size
      return true
    }
  }
  function close() {
    warming = false
    transfers.abort()
    pending.clear()
    for (const gate of waiting.values()) gate.resolve()
    waiting.clear()
  }
  const base = {
    size: plan.bytes,
    identity: plan.sha256,
    close,
    cancelStartup() {
      if (transfers.signal.aborted) return
      close()
      // Cold resets retain only already verified blocks. Give on-demand
      // reads from the replacement kernel a new cancellation signal.
      transfers = new AbortController()
    },
    prime(load: LoadPack): Promise<boolean> {
      if (prefetch || priming || stats.reads || !warming)
        return Promise.resolve(false)
      priming = true
      for (const index of plan.prefetch)
        waiting.set(index, Promise.withResolvers<void>())
      return prime(load)
        .catch(() => false)
        .then((success) => {
          for (const gate of waiting.values()) gate.resolve()
          waiting.clear()
          if (!success && warming) schedule()
          return success
        })
    },
    async read(offset: number, length: number) {
      const signal = transfers.signal
      signal.throwIfAborted()
      if (
        !Number.isSafeInteger(offset) ||
        !Number.isSafeInteger(length) ||
        offset < 0 ||
        length < 0 ||
        offset + length > plan.bytes
      )
        throw Error('Invalid image read')
      stats.reads++
      let lo = 0,
        hi = starts.length
      while (lo + 1 < hi) {
        const mid = (hi + lo) >>> 1
        if (starts[mid]! <= offset) lo = mid
        else hi = mid
      }
      let filled = 0
      const result = new Uint8Array(length)
      for (let index = lo; filled < length; index++) {
        const gate = waiting.get(index)
        if (gate) {
          await gate.promise
          signal.throwIfAborted()
        }
        const data = await part(index)
        signal.throwIfAborted()
        const begin = offset + filled - starts[index]!
        const size = Math.min(length - filled, data.length - begin)
        result.set(data.subarray(begin, begin + size), filled)
        filled += size
      }
      return result
    },
  }
  if (prefetch) schedule()
  return { base, stats }
}
