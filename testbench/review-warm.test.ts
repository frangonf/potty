import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { buildDiskPlan } from '../packaging/review-disk.mjs'
import { buildReviewWarm } from '../packaging/review-warm.mjs'
import { GUEST_BUILD } from '../packages/protocol/src/files.ts'
import {
  openReviewDisk,
  validateDisk,
} from '../packages/session/src/review-disk.ts'
import { loadReviewWarm } from '../packages/session/src/review-warm.ts'
import type { ReviewDisk } from '../packages/session/src/review-types.ts'

const image = Buffer.alloc(12288)
image.fill(17, 0, 4096)
image.fill(42, 8192)
const url = 'https://trusted.invalid/base.erofs'
const order = [
  [8192, 4096],
  [0, 4096],
]
const disk = validateDisk(
  buildDiskPlan(image, url, order) as ReviewDisk,
  (value) => value,
)
const packed = Buffer.concat(
  order.map(([start, n]) => image.subarray(start!, start! + n!)),
)
const template = {
  url: 'https://trusted.invalid/base.pack',
  image: disk.sha256,
  kernel: GUEST_BUILD,
  memoryMiB: 384,
  sha256: hash('sha256', packed),
  bytes: packed.length,
}

test('an installed pack has its own same-origin URL and bounded metadata', () => {
  const local = (value: string) => {
    const url = new URL(value, 'https://trusted.invalid')
    if (url.origin !== 'https://trusted.invalid') throw Error('Cross-site pack')
    return url.href
  }
  assert.deepEqual(
    validateDisk(
      { ...disk, template: { ...template, url: '/base.pack' } },
      local,
    ).template,
    template,
  )
  for (const extra of [
    { url: 'https://remote.invalid/' },
    { kernel: 'no' },
    { image: 0 },
    { bytes: 2 ** 30 },
    { memoryMiB: 4096 },
  ])
    assert.throws(() =>
      validateDisk(
        { ...disk, template: { ...template, ...extra } } as ReviewDisk,
        local,
      ),
    )
})

test('one verified disk pack can overlap boot and cannot replace unselected bytes', async (t) => {
  let reads = 0
  t.mock.method(
    globalThis,
    'fetch',
    async (address: string, init: RequestInit) => {
      assert.equal(address, url)
      assert.equal(new Headers(init.headers).get('Range'), 'bytes=4096-8191')
      reads++
      return new Response(image.subarray(4096, 8192), {
        status: 206,
        headers: { 'Content-Range': 'bytes 4096-8191/12288' },
      })
    },
  )
  const { base } = openReviewDisk(disk, { cache: false, prefetch: false })
  const pending = Promise.withResolvers<Uint8Array>()
  const primed = base.prime(async (size) => {
    assert.equal(size, packed.length)
    return pending.promise
  })
  const requested = base.read(8192, 4096)
  assert.equal((await base.read(4096, 1))[0], 0)
  pending.resolve(new Uint8Array(packed))
  assert.equal(await primed, true)
  assert.deepEqual(await requested, new Uint8Array(image.subarray(8192)))
  assert.deepEqual(await base.read(0, image.length), new Uint8Array(image))
  assert.equal(reads, 1)
})

test('a tampered pack cannot change any region and failed priming retries verified ranges', async (t) => {
  const damaged = new Uint8Array(packed)
  damaged[4100] = 0
  let requests = 0
  t.mock.method(globalThis, 'fetch', async (_: string, init: RequestInit) => {
    const match = /^bytes=(\d+)-(\d+)$/.exec(
      new Headers(init.headers).get('Range')!,
    )!
    const start = Number(match[1]),
      end = Number(match[2])
    requests++
    return new Response(image.subarray(start, end + 1), {
      status: 206,
      headers: {
        'Content-Range': 'bytes ' + start + '-' + end + '/' + image.length,
      },
    })
  })
  const { base } = openReviewDisk(disk, { cache: false, prefetch: false })
  assert.equal(await base.prime(async () => damaged), false)
  assert.deepEqual(await base.read(0, image.length), new Uint8Array(image))
  assert.equal(requests, 3)
})

test('a review template is bounded, digest checked and fetched without ambient authority', async (t) => {
  let content = packed
  t.mock.method(
    globalThis,
    'fetch',
    async (address: string, init: RequestInit) => {
      assert.equal(address, template.url)
      assert.equal(init.redirect, 'error')
      assert.equal(init.mode, 'same-origin')
      assert.equal(init.credentials, 'omit')
      return new Response(content)
    },
  )
  assert.deepEqual(
    await loadReviewWarm(template, packed.length),
    new Uint8Array(packed),
  )
  content = Buffer.from(packed)
  content[0] = 0
  await assert.rejects(loadReviewWarm(template, packed.length))
  content = Buffer.concat([packed, Buffer.from([1])])
  await assert.rejects(loadReviewWarm(template, packed.length))
  content = packed.subarray(0, 100)
  await assert.rejects(loadReviewWarm(template, packed.length))
  await assert.rejects(loadReviewWarm({ ...template, bytes: 2 ** 31 }, 2 ** 31))
  await assert.rejects(loadReviewWarm(template, packed.length - 1))
})

test('a disk pack has no memory payload and matches the public prefetch order', () => {
  const artifact = buildReviewWarm(image, disk, '/base.pack')
  assert.ok(artifact)
  assert.deepEqual(artifact.bytes, packed)
  assert.deepEqual(artifact.template, { ...template, url: '/base.pack' })
  assert.equal(
    buildReviewWarm(image, { ...disk, prefetch: [] }, '/empty'),
    undefined,
  )
  assert.throws(() => buildReviewWarm(packed, disk, '/forged'))
})

test('memory experiments reject oversized, truncated and inconsistent CPU or disk metadata before decoding', async () => {
  const { validateMemory } = await import('./review-warm-browser.ts')
  const header = {
    version: 1,
    cpus: 1,
    memory64: false,
    memoryBytes: 384 * 1024 * 1024,
    inputBytes: 0,
    chunks: 1,
    disks: [{ name: disk.sha256, stamp: 'base ' + disk.sha256, gen: 0 }],
    devices: { vsock: { guestCid: 3, rxMax: 32448 } },
  }
  const create = (extra: object = {}) => {
    const encoded = new TextEncoder().encode(
      JSON.stringify({ ...header, ...extra }),
    )
    const bytes = Buffer.alloc(12 + encoded.length + 65540)
    bytes.write('KWSNAP1\n')
    bytes.writeUint32LE(encoded.length, 8)
    bytes.set(encoded, 12)
    return bytes
  }
  validateMemory(create(), disk.sha256)
  for (const change of [
    { cpus: 2 },
    { memoryBytes: 2 ** 40 },
    { chunks: -1 },
    { ttys: [{}] },
    { devices: { net: {} } },
  ])
    assert.throws(() => validateMemory(create(change), disk.sha256))
  assert.throws(() => validateMemory(create().subarray(0, -1), disk.sha256))
  assert.throws(() => validateMemory(create(), 'wrong'))
})

test('a repeating reviewer uses independently verified cached blocks instead of fetching the pack again', async (t) => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'caches')
  const stored = new Map<string, Response>()
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      async open() {
        return {
          async match(key: string) {
            return stored.get(key)?.clone()
          },
          async put(key: string, body: Response) {
            stored.set(key, body)
          },
        }
      },
    },
  })
  t.after(() => {
    if (prior) Object.defineProperty(globalThis, 'caches', prior)
    else Reflect.deleteProperty(globalThis, 'caches')
  })
  const a = openReviewDisk(disk, { prefetch: false })
  assert.equal(await a.base.prime(async () => packed), true)
  const b = openReviewDisk(disk, { prefetch: false })
  let loads = 0
  assert.equal(
    await b.base.prime(async () => {
      loads++
      return packed
    }),
    false,
  )
  assert.deepEqual(
    await b.base.read(0, 4096),
    new Uint8Array(image.subarray(0, 4096)),
  )
  assert.deepEqual(
    await b.base.read(8192, 4096),
    new Uint8Array(image.subarray(8192)),
  )
  assert.equal(loads, 0)
  assert.equal(b.stats.networkBytes, 0)
  assert.equal(b.stats.cacheBytes, packed.length)
})
