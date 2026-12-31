import { BaseDisk, HttpBase } from 'unkernel/web'
import { IMAGE_BLOCK, IMAGE_REQUEST } from './app-limits.ts'

/** Read the app's boot ranges alongside Linux startup, on the same read-only
 * disk used for demand reads and subsequent snapshot restores. */
export async function openAppImage(
  url: string,
  profile: { bytes: number; ranges: [number, number][] },
): Promise<BaseDisk> {
  const base = await HttpBase.open(url, {
    strict: true,
    cacheTurns: true,
    chunkSize: IMAGE_BLOCK,
    maxRequest: IMAGE_REQUEST,
    readAhead: false,
    prefetch: false,
    background: false,
  })
  if (base.size !== profile.bytes) throw Error('Unexpected app image size')
  if (!base.validator) throw Error('Missing app image validator')
  // Keep the remaining connections available for the kernel and demand reads.
  // HttpBase shares pending chunks and checks each range against the probe.
  const queue = profile.ranges.values()
  async function prefetch() {
    for (const [offset, length] of queue) await base.read(offset, length)
  }
  // A speculative failure leaves missing chunks for strict reads on demand.
  for (let i = 0; i < 4; i++) void prefetch().catch(() => {})
  return new BaseDisk(base)
}
