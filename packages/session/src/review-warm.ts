import { createKernel, type BaseDisk } from 'unkernel/web'
import { digest, GUEST_BUILD } from '../../protocol/src/files.ts'
import { exactBytes, hex, type LoadPack } from './review-disk.ts'

import type { ReviewDisk } from './review-types.ts'
type Template = NonNullable<ReviewDisk['template']>
type Segments = NonNullable<ReviewDisk['segments']>
type PackBase = BaseDisk['base'] & {
  prime?(load: LoadPack): Promise<boolean>
}
type Machine = {
  kernel: Uint8Array
  distro: BaseDisk
  worker: false
  cpus: 1
  memoryMiB: number
}

export async function loadReviewWarm(
  template: Template | Segments['parts'][number],
  expected: number,
  signal = AbortSignal.timeout(30000),
) {
  const { bytes, url, sha256 } = template
  if (
    !Number.isSafeInteger(bytes) ||
    bytes !== expected ||
    bytes < 4096 ||
    bytes > 64 * 1024 * 1024 ||
    !hex(sha256)
  )
    throw Error('Invalid review pack')
  const response = await fetch(url, {
    credentials: 'omit',
    mode: 'same-origin',
    redirect: 'error',
    signal,
  })
  const payload = await exactBytes(response, bytes, signal)
  if ((await digest(payload)) !== sha256)
    throw Error('Review pack digest mismatch')
  return payload
}

export function primeReview(
  base: PackBase,
  memoryMiB: number,
  pack: Template | Segments,
) {
  if (!base.prime) return Promise.resolve(false)
  return base.prime(async (size, index, signal) => {
    if (
      pack.kernel !== GUEST_BUILD ||
      pack.image !== base.identity ||
      pack.memoryMiB !== memoryMiB
    )
      throw Error('Incompatible review pack')
    return loadReviewWarm(
      'parts' in pack ? pack.parts[index]! : pack,
      size,
      signal,
    )
  })
}

/** Restore only immutable image ranges. Kernel, entropy and identity are always fresh. */
export async function bootWithTemplate(
  machine: Machine,
  template?: Template | Segments,
) {
  // The host already checked the kernel digest before creating the machine.
  // The disk checks each block independently against the installed read plan.
  const pending = template
    ? primeReview(machine.distro.base, machine.memoryMiB, template)
    : undefined
  const vm = await createKernel(machine)
  // The legacy result reports completion of a single pack. For segments,
  // let the guest continue as soon as its own reads have been verified.
  return {
    vm,
    restored: template && 'parts' in template ? false : Boolean(await pending),
  }
}
