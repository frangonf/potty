import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { verifySiteDisk } from '../packaging/review-derived-sources.mjs'
import { buildDiskPlan } from '../packaging/review-disk.mjs'
import { buildReviewWarm, splitReviewWarm } from '../packaging/review-warm.mjs'
import {
  openReviewDisk,
  validateDisk,
} from '../packages/session/src/review-disk.ts'
import { primeReview } from '../packages/session/src/review-warm.ts'
import { reviewDisk, type Config } from '../apps/review/src/reviews.ts'
import { reviewProfile } from '../packaging/review-images.mjs'
import { readFileSync } from 'node:fs'
import type { ReviewDisk } from '../packages/session/src/review-disk-plan.ts'

const block = 524288
const image = Buffer.alloc(block * 4)
for (let i = 0; i < 4; i++) image.fill(i + 1, i * block, (i + 1) * block)
const profile = {
  bytes: image.length,
  sha256: hash('sha256', image),
  ranges: [
    [2 * block, block],
    [0, block],
    [block, block],
  ],
}
const path = '/fastapi-' + profile.sha256.slice(0, 16) + '.erofs'
const plain = buildDiskPlan(image, path, profile.ranges) as ReviewDisk
const warm = buildReviewWarm(image, plain, undefined, 512)!
const result = splitReviewWarm(plain, warm)
const local = (value: string) => {
  const url = new URL(value, 'https://trusted.invalid')
  if (url.origin !== 'https://trusted.invalid' || url.search || url.hash)
    throw Error('Untrusted URL')
  return url.href
}
const input = { ...plain, segments: result.segments } as ReviewDisk
const plan = validateDisk(input, local)
const segments = plan.segments!
function open() {
  return openReviewDisk(plan, { cache: false, prefetch: false })
}
test('512 MiB Python profile shares its exact disk with the ordinary runtime and leaves other choices unchanged', () => {
  const config: Config = {
    origin: 'https://trusted.invalid',
    preview: 'https://{slot}.invalid',
    gateway: false,
    local: false,
    node: plain,
    fastapi: plain,
    vite: plain,
    fastapi512: input,
  }
  assert.equal(reviewDisk(config, 'fastapi', 512), input)
  for (const runtime of ['node', 'vite'] as const)
    assert.equal(reviewDisk(config, runtime, 512), plain)
  assert.equal(reviewDisk(config, 'fastapi', 384), plain)
  assert.equal(
    reviewDisk({ ...config, fastapi512: undefined }, 'fastapi', 512),
    plain,
  )
  assert.equal(
    reviewDisk(
      { ...config, fastapi512: { ...input, sha256: 'c'.repeat(64) } },
      'fastapi',
      512,
    ),
    plain,
  )
  assert.equal(
    reviewDisk({ ...config, fastapi: undefined }, 'fastapi', 512),
    undefined,
  )
  for (const name of ['branch-fastapi', 'review-python']) {
    const base = JSON.parse(
      readFileSync('packaging/' + name + '-profile.json', 'utf8'),
    )
    const secondary = reviewProfile('fastapi', base.sha256, base.bytes, 512)
    assert.equal(secondary.sha256, base.sha256)
    assert.equal(secondary.bytes, base.bytes)
    assert(secondary.ranges.length > 1 && secondary.ranges.length <= 512)
    assert.notDeepEqual(secondary.ranges, base.ranges)
    assert.deepEqual(reviewProfile('fastapi', base.sha256, base.bytes), base)
    assert.equal(
      reviewProfile('fastapi', base.sha256, base.bytes + 1, 512),
      undefined,
    )
  }
})
function range(init: RequestInit) {
  const match = /^bytes=(\d+)-(\d+)$/.exec(
    new Headers(init.headers).get('Range')!,
  )!
  const start = Number(match[1]),
    end = Number(match[2])
  return new Response(image.subarray(start, end + 1), {
    status: 206,
    headers: {
      'Content-Range': 'bytes ' + start + '-' + end + '/' + image.length,
    },
  })
}
test('installer checks the complete image and regenerates the same ordered independent segments', () => {
  assert.deepEqual(
    segments.parts.map((p) => p.count),
    [1, 1, 1],
  )
  const verified = verifySiteDisk('fastapi', image, input, profile)
  assert.deepEqual(verified?.segments, input.segments)
  assert.deepEqual(
    Buffer.concat(result.files.map((file: { bytes: Buffer }) => file.bytes)),
    warm.bytes,
  )
  const changed = structuredClone(input)
  changed.segments!.parts[0]!.sha256 = '9'.repeat(64)
  assert.throws(() => verifySiteDisk('fastapi', image, changed, profile))
  assert.throws(() =>
    splitReviewWarm(plain, { ...warm, bytes: Buffer.alloc(warm.bytes.length) }),
  )
  assert.throws(() =>
    splitReviewWarm({ ...plain, prefetch: plain.prefetch.toReversed() }, warm),
  )
})
test('installer and SDK reject ambiguous, oversized, malformed or foreign segments', () => {
  const first = segments.parts[0]!
  for (const extra of [
    { parts: [] },
    { parts: new Array(17).fill(first) },
    { parts: [first] },
    { kernel: '' },
    { image: '' },
    { memoryMiB: 4096 },
    ...[
      { count: 0 },
      { count: 1.5 },
      { count: 2 },
      { count: Infinity },
      { bytes: 4096 },
      { bytes: Infinity },
      { sha256: 'bad' },
      { url: 'https://remote.invalid/' + first.sha256 + '.pack' },
      { url: '/reviews/' + first.sha256 + '.pack' },
      { url: '/reviews/evil.bin' },
    ].map((change) => ({
      parts: [{ ...first, ...change }, ...segments.parts.slice(1)],
    })),
  ]) {
    assert.throws(() =>
      validateDisk({ ...plan, segments: { ...segments, ...extra } }, local),
    )
  }
  assert.throws(() => validateDisk({ ...plan, template: warm.template }, local))
})
test('a verified early read and an unprofiled range can finish while the next segment remains in flight', async (t) => {
  const pending = Promise.withResolvers<Response>()
  const waiting = Promise.withResolvers<void>()
  const sent: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.credentials, 'omit')
    assert.equal(init.mode, 'same-origin')
    assert.equal(init.redirect, 'error')
    sent.push(url)
    if (url === plan.url) return range(init)
    const part = segments.parts.findIndex((p) => p.url === url)
    if (part === 1) {
      waiting.resolve()
      return pending.promise
    }
    return new Response(result.files[part]!.bytes)
  })
  const { base } = open()
  const done = primeReview(base, 512, segments)
  await waiting.promise
  assert.equal((await base.read(2 * block, 1))[0], 3)
  assert.equal((await base.read(3 * block, 1))[0], 4)
  let completed = false
  const later = base.read(0, 1).then((x) => {
    completed = true
    return x
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert(!completed)
  pending.resolve(new Response(result.files[1]!.bytes))
  assert.equal((await later)[0], 1)
  assert.equal(await done, true)
  assert.equal(sent.filter((s) => s === plan.url).length, 1)
  base.close()
})
test('bad bytes, digest, shape or memory never replace a verified range', async (t) => {
  for (const issue of [
    'digest',
    'block',
    'truncated',
    'excess',
    'memory',
    'kernel',
    'image',
  ]) {
    const broken = structuredClone(plan)
    const part = broken.segments!.parts[1]!
    let body = Buffer.from(result.files[1]!.bytes)
    if (issue === 'truncated') body = body.subarray(0, 100)
    if (issue === 'excess') body = Buffer.concat([body, Buffer.alloc(1)])
    if (issue === 'digest' || issue === 'block') body[0] = 255
    if (issue === 'block') {
      part.sha256 = hash('sha256', body)
      part.url = local('/' + part.sha256 + '.pack')
    }
    if (issue === 'kernel' || issue === 'image')
      broken.segments![issue] = '1'.repeat(64)
    const sent: string[] = []
    const fn = t.mock.method(
      globalThis,
      'fetch',
      async (url: string, init: RequestInit) => {
        sent.push(url)
        if (url === broken.url) return range(init)
        return new Response(url === part.url ? body : result.files[0]!.bytes)
      },
    )
    const { base } = openReviewDisk(broken, { cache: false, prefetch: false })
    const done = primeReview(
      base,
      issue === 'memory' ? 384 : 512,
      broken.segments!,
    )
    const read = base.read(0, image.length)
    assert.equal(await done, false)
    assert.deepEqual(await read, new Uint8Array(image))
    const incompatible = ['memory', 'image', 'kernel'].includes(issue)
    assert.equal(
      sent.filter((s) => s === broken.url).length,
      incompatible ? 4 : 3,
    )
    assert.equal(
      sent.filter((s) => s !== broken.url).length,
      incompatible ? 0 : 2,
    )
    base.close()
    fn.mock.restore()
  }
})
test('shutdown stops waiting reads and speculative fallback, a cold reset can reuse checked ranges', async (t) => {
  for (const reset of [false, true]) {
    const started = Promise.withResolvers<void>()
    let reads = 0,
      stopped = false
    const fn = t.mock.method(
      globalThis,
      'fetch',
      async (url: string, init: RequestInit) => {
        if (url === plan.url) {
          reads++
          return range(init)
        }
        started.resolve()
        return new Response(
          new ReadableStream({
            cancel() {
              stopped = true
            },
          }),
        )
      },
    )
    const { base } = open()
    const done = primeReview(base, 512, segments)
    const queued = base.read(0, 1)
    await started.promise
    await new Promise((resolve) => setImmediate(resolve))
    if (reset) base.cancelStartup()
    else base.close()
    await assert.rejects(queued)
    assert.equal(await done, false)
    assert(stopped)
    assert.equal(reads, 0)
    if (reset) assert.equal((await base.read(0, 1))[0], 1)
    else await assert.rejects(base.read(0, 1))
    base.close()
    fn.mock.restore()
  }
})

test('a cold reset aborts in-flight fallback ranges and releases new reads on the same base', async (t) => {
  const { base } = open()
  const first = Promise.withResolvers<void>()
  let requests = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, plan.url)
    if (requests++) return range(init)
    first.resolve()
    return new Response(new ReadableStream(), {
      status: 206,
      headers: {
        'Content-Range': 'bytes 0-' + (block - 1) + '/' + image.length,
      },
    })
  })
  const stalled = base.read(0, 1)
  await first.promise
  await new Promise((resolve) => setImmediate(resolve))
  base.cancelStartup()
  const resumed = base.read(0, 1)
  await assert.rejects(stalled)
  assert.equal((await resumed)[0], 1)
  assert.equal(requests, 2)
  base.close()
})

test('a dropped range is retried within one read, a wrong range or digest is not', async (t) => {
  const drop = () => Promise.reject(new TypeError('network'))
  const broken = async (init: RequestInit) => {
    const { headers } = range(init)
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(100))
        controller.error(new TypeError('network'))
      },
    })
    return new Response(body, { status: 206, headers })
  }
  const status = (code: number) => async () =>
    new Response(null, { status: code })
  const corrupt = async (init: RequestInit) => {
    const { headers } = range(init)
    return new Response(new Uint8Array(block), { status: 206, headers })
  }
  for (const [failures, requests, error] of [
    [[drop, broken], 3],
    [[status(503)], 2],
    [[drop, drop, drop], 3, /network/],
    [[status(502), status(502), status(502)], 3, /exact byte ranges/],
    [[status(404)], 1, /exact byte ranges/],
    [[status(200)], 1, /exact byte ranges/],
    [[corrupt], 1, /digest/],
  ] as const) {
    let sent = 0
    const fn = t.mock.method(
      globalThis,
      'fetch',
      async (_: string, init: RequestInit) =>
        failures[sent++]?.(init) ?? range(init),
    )
    const { base, stats } = open()
    if (error) await assert.rejects(base.read(0, 1), error)
    else {
      assert.equal((await base.read(0, 1))[0], 1)
      assert.equal(stats.networkBytes, block)
    }
    assert.equal(sent, requests)
    base.close()
    fn.mock.restore()
  }
})

test('closing the disk ends a read that is waiting to retry', async (t) => {
  let sent = 0
  const failed = Promise.withResolvers<void>()
  t.mock.method(globalThis, 'fetch', async () => {
    sent++
    failed.resolve()
    throw new TypeError('network')
  })
  const { base } = open()
  const read = assert.rejects(base.read(0, 1), { name: 'AbortError' })
  await failed.promise
  await new Promise((resolve) => setImmediate(resolve))
  base.close()
  await read
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(sent, 1)
})
