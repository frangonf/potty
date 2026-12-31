// Capture only first-use page numbers. No memory, project files or process
// state from the guest enter the installer's read-only disk profile.
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { BaseDisk, createKernel } from 'unkernel/web'
import { buildWorkshop } from '../packaging/review-django.mjs'
import { trustedImage } from '../packaging/review-images.mjs'
import { GUEST_BUILD } from '../packages/protocol/src/files.ts'
import { parseReview } from '../packages/protocol/src/review.ts'
import {
  installReview,
  runServices,
} from '../packages/session/src/review-runtime.ts'
import { IMAGE_BLOCK } from '../packages/session/src/app-limits.ts'
import { nodeRanges } from './review-node.ts'

const { image, profile } = trustedImage('fastapi')
const kernel = readFileSync(
  new URL(import.meta.resolve('unkernel/unkernel.wasm')),
)
assert.equal(hash('sha256', kernel), GUEST_BUILD)
mkdirSync('.potty-dev', { recursive: true })
assert(lstatSync('.potty-dev').isDirectory())
const work = mkdtempSync(resolve('.potty-dev', 'review-profile-'))
try {
  const root = join(work, 'django')
  await buildWorkshop(root, { artifactOnly: true })
  const { manifest, files } = parseReview(
    readFileSync(join(root, 'workshop.bin')),
  )
  assert.equal(manifest.memoryMiB, 512)
  const pages = new Map<number, number>()
  const distro = new BaseDisk({
    identity: profile.sha256,
    size: image.length,
    read(offset, length) {
      for (let page = offset; page < offset + length; page += IMAGE_BLOCK)
        if (!pages.has(page)) pages.set(page, pages.size)
      return image.subarray(offset, offset + length)
    },
  })
  const vm = await createKernel({
    kernel,
    distro,
    cpus: 1,
    memoryMiB: 512,
    worker: false,
  })
  try {
    assert.equal(vm.stats().net, undefined)
    await installReview(vm, files)
    await runServices(vm, manifest, false)
    const get = async (path: string) => {
      const response = await vm.fetch('http://localhost:' + path, {
        signal: AbortSignal.timeout(10000),
      })
      assert.equal(response.status, 200)
      return response.json()
    }
    const body = await get('4046/workshops')
    assert.equal(body.workshops[2].title, 'Pinch pots')
    assert.equal(body.django, '5.2.20')
    assert.equal((await get('4045/capacity?seats=24&used=15')).remaining, 9)
  } finally {
    await vm.stop()
  }
  // The exact same page and range caps apply to every image. Rank a
  // contiguous run by its earliest use, even for out-of-order access.
  const ranges = nodeRanges(new Set(pages.keys()))
    .map(([offset, length]) => {
      let rank = pages.size
      for (let i = offset; i < offset + length; i += IMAGE_BLOCK)
        rank = Math.min(rank, pages.get(i)!)
      return { rank, offset, length }
    })
    .sort((a, b) => a.rank - b.rank)
    .map(({ offset, length }) => [offset, length])
  console.log(
    JSON.stringify({ sha256: profile.sha256, bytes: image.length, ranges }),
  )
} finally {
  rmSync(work, { force: true, recursive: true })
}
