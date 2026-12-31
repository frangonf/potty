import { sha256 } from '@noble/hashes/sha2.js'

async function bounded(response: Response, limit: number) {
  if (
    !response.body ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 64 * 1024 * 1024
  )
    throw Error('Invalid guest asset limit')
  let bytes = new Uint8Array(Math.min(limit, 65536))
  let length = 0
  for await (const chunk of response.body) {
    const next = length + chunk.byteLength
    if (next > limit) throw Error('Guest asset exceeds size limit')
    if (next > bytes.length) {
      const larger = new Uint8Array(
        Math.min(limit, Math.max(next, bytes.length * 2)),
      )
      larger.set(bytes)
      bytes = larger
    }
    bytes.set(chunk, length)
    length = next
  }
  return bytes.subarray(0, length)
}

export async function verifiedBytes(
  url: string,
  expected: string,
  options?: { limit: number; signal?: AbortSignal },
) {
  options?.signal?.throwIfAborted()
  const response = await fetch(url, {
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
    ...(options?.signal ? { signal: options.signal } : {}),
  })
  if (!response.ok) throw Error('Missing guest image')
  const bytes = options
    ? await bounded(response, options.limit)
    : new Uint8Array(await response.arrayBuffer())
  options?.signal?.throwIfAborted()
  const digest = Array.from(sha256(bytes), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  if (digest !== expected) throw Error('Guest image digest mismatch')
  return bytes
}
