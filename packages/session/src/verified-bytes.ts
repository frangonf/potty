import { sha256 } from '@noble/hashes/sha2.js'

export async function verifiedBytes(url: string, expected: string) {
  const response = await fetch(url, {
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
  })
  if (!response.ok) throw Error('Missing guest image')
  const bytes = new Uint8Array(await response.arrayBuffer())
  const digest = Array.from(sha256(bytes), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  if (digest !== expected) throw Error('Guest image digest mismatch')
  return bytes
}
