// Isolated smoke and profile generation for the optional Node disk. Only
// builds the repository's synthetic #258 fixture, never a supplied PR.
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
import { parseArgs } from 'node:util'
import { BaseDisk, createKernel, type KernelHandle } from 'unkernel/web'
import { demoReviews } from '../packaging/review-demo.mjs'
import {
  verifySiteDisk,
  verifyAsset,
  readInstalled as boundedFile,
} from '../packaging/review-derived-sources.mjs'
import { trustedImage } from '../packaging/review-images.mjs'
import { buildDiskPlan } from '../packaging/review-disk.mjs'
import { buildReviewWarm } from '../packaging/review-warm.mjs'
import { GUEST_BUILD } from '../packages/protocol/src/files.ts'
import { parseReview } from '../packages/protocol/src/review.ts'
import {
  IMAGE_BLOCK as block,
  IMAGE_REQUEST as request,
} from '../packages/session/src/app-limits.ts'
import {
  openReviewDisk,
  validateDisk,
} from '../packages/session/src/review-disk.ts'
import type { ReviewDisk } from '../packages/session/src/review-disk-plan.ts'
import {
  installReview,
  runServices,
} from '../packages/session/src/review-runtime.ts'
import { bootWithTemplate } from '../packages/session/src/review-warm.ts'

// Adjacent offsets compress together across the whole pack. Never add filler.
export function nodeRanges(pages: Set<number>) {
  const ranges: [number, number][] = []
  if (!pages.size || pages.size * block > 64 * 1024 * 1024)
    throw Error('Node pack exceeds byte budget')
  for (const offset of [...pages].sort((a, b) => a - b)) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset % block)
      throw Error('Invalid page offset')
    const last = ranges.at(-1)
    if (last && last[0] + last[1] === offset && last[1] < request)
      last[1] += block
    else ranges.push([offset, block])
  }
  if (ranges.length > 512) throw Error('Node pack exceeds range budget')
  return ranges
}

// Keep the single pack's reviewed slices. A new access outside those
// slices remains an ordinary range read. Unused slices go last.
export function nodeOrder(
  profile: { sha256: string; bytes: number; ranges: [number, number][] },
  pages: Set<number>,
) {
  const { sha256, bytes, ranges } = profile
  const rank = new Map([...pages].map((offset, i) => [offset, i]))
  const indices = ranges
    .map(([start, length], index) => {
      if (
        !Number.isSafeInteger(start) ||
        start < 0 ||
        start % block ||
        !Number.isSafeInteger(length) ||
        length <= 0 ||
        length > request ||
        length % block ||
        start > bytes - length
      )
        throw Error('Invalid startup range')
      let first = pages.size
      for (let i = 0; i < length; i += block)
        first = Math.min(first, rank.get(start + i) ?? pages.size)
      return { index, first }
    })
    .sort((a, b) => a.first - b.first)
    .map(({ index }) => index)
  return {
    sha256,
    bytes,
    rangesSha256: hash('sha256', JSON.stringify(ranges)),
    indices,
  }
}

async function fixture(memoryMiB: number) {
  mkdirSync('.potty-dev', { recursive: true })
  assert(lstatSync('.potty-dev').isDirectory())
  const work = mkdtempSync(resolve('.potty-dev', 'review-node-'))
  try {
    const { review } = await demoReviews(work, { vite: memoryMiB === 512 })
    const parsed = parseReview(readFileSync(join(work, review + '.bin')))
    assert.equal(parsed.manifest.memoryMiB, memoryMiB)
    assert.equal(parsed.manifest.runtime, 'node')
    assert.equal(parsed.manifest.network, 'offline')
    return parsed
  } finally {
    rmSync(work, { force: true, recursive: true })
  }
}

async function check(
  vm: KernelHandle,
  app: Awaited<ReturnType<typeof fixture>>,
) {
  assert.equal(vm.stats().net, undefined)
  await installReview(vm, app.files)
  await runServices(vm, app.manifest, false)
  const response = await vm.fetch('http://localhost:3000/api/notes', {
    signal: AbortSignal.timeout(10000),
  })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.match(body.server, /Node v26\.15\.1 on linux arm64/)
  assert.equal(body.notes.length, 3)
  assert.equal(body.notes[2].text, 'Call Ana')
}

function verifyHost(host: string, kernel: Buffer) {
  assert(
    lstatSync(host).isDirectory() &&
      lstatSync(join(host, 'potty')).isDirectory(),
  )
  const plan = JSON.parse(
    boundedFile(join(host, 'config.json'), 1024 * 1024).toString('utf8'),
  ).node
  const profile = JSON.parse(
    readFileSync('packaging/review-node-profile.json', 'utf8'),
  )
  const file = 'node-' + profile.sha256.slice(0, 16) + '.erofs'
  const image = boundedFile(join(host, file), profile.bytes)
  const pack = verifySiteDisk('node', image, plan, profile)
  assert(pack, 'Missing verified Node pack')
  // Resolve only the installer's independently regenerated filename.
  const ghost = readFileSync('packages/session/dist/guest/ghostty.wasm')
  console.log(
    JSON.stringify({
      image: profile.sha256,
      memoryMiB: pack.template.memoryMiB,
      ...(pack.files
        ? {
            segments: pack.files.map(({ url, bytes }) =>
              verifyAsset(join(host, url), bytes),
            ),
          }
        : { pack: verifyAsset(join(host, pack.template.url), pack.bytes) }),
      kernel: verifyAsset(join(host, 'potty/unkernel.wasm'), kernel),
      terminal: verifyAsset(join(host, 'potty/ghostty.wasm'), ghost),
    }),
  )
}

async function main() {
  const { values } = parseArgs({
    options: {
      profile: { type: 'boolean' },
      order: { type: 'boolean' },
      host: { type: 'string' },
    },
  })
  const kernel = readFileSync(
    new URL(import.meta.resolve('unkernel/unkernel.wasm')),
  )
  assert.equal(hash('sha256', kernel), GUEST_BUILD)
  assert(
    Object.keys(values).length <= 1,
    'Use --host, --order or --profile separately',
  )
  if (values.host !== undefined) {
    assert(values.host)
    return verifyHost(values.host, kernel)
  }
  assert(
    process.env.POTTY_BRANCH_BASE,
    'Set POTTY_BRANCH_BASE to the optional review-node.nix output',
  )
  const { image, profile } = trustedImage('node')
  const { sha256, bytes } = profile
  assert.equal(
    sha256,
    '390966a9200f78c14261eb22bf6ca664d0c962487b98c866dbaff8aaa55f8aee',
  )
  const machine = { kernel, worker: false, cpus: 1 } as const
  if (values.profile || values.order) {
    const app = await fixture(512)
    const pages = new Set<number>()
    const distro = new BaseDisk({
      identity: sha256,
      size: bytes,
      read(offset, length) {
        assert.equal(offset % block, 0)
        assert.equal(length % block, 0)
        for (let i = offset; i < offset + length; i += block) pages.add(i)
        return image.subarray(offset, offset + length)
      },
    })
    const vm = await createKernel({ ...machine, memoryMiB: 512, distro })
    try {
      await check(vm, app)
      const result = values.order
        ? nodeOrder(profile, pages)
        : { sha256, bytes, ranges: nodeRanges(pages) }
      console.log(JSON.stringify(result))
    } finally {
      await vm.stop()
    }
    return
  }
  const url = 'https://runtime.invalid/base.erofs'
  const disk = validateDisk(
    buildDiskPlan(image, url, profile.ranges) as ReviewDisk,
    (x) => x,
  )
  for (const [memoryMiB, packMemory] of [
    [512, 512],
    [384, 384],
    [384, 512],
  ] as const) {
    const app = await fixture(memoryMiB)
    const pack = buildReviewWarm(
      image,
      disk,
      'https://runtime.invalid/base.pack',
      packMemory,
    )
    assert(pack)
    const { template } = pack
    assert.equal(
      template.sha256,
      '235730f0148d4cde2a6d4027eadfd3accd65bc29d54078f5b6819cac7c6b65a6',
    )
    assert.equal(template.bytes, 60039168)
    let packs = 0,
      ranges = 0
    const fetch = globalThis.fetch
    // Supply the exact decoded install assets locally. There are no sockets,
    // service credentials, checkpoints or writable host mounts.
    globalThis.fetch = async (input, init) => {
      assert.equal(init?.credentials, 'omit')
      assert.equal(init.mode, 'same-origin')
      assert.equal(init.redirect, 'error')
      if (input === template.url) {
        packs++
        return new Response(pack.bytes)
      }
      assert.equal(input, url)
      const pair = /^bytes=(\d+)-(\d+)$/.exec(
        new Headers(init.headers).get('Range') ?? '',
      )
      assert(pair)
      const start = Number(pair[1]),
        end = Number(pair[2])
      assert(start <= end && end < bytes && end - start < request)
      ranges++
      return new Response(image.subarray(start, end + 1), {
        status: 206,
        headers: {
          'Content-Range': 'bytes ' + start + '-' + end + '/' + bytes,
        },
      })
    }
    try {
      const { base } = openReviewDisk(disk, { cache: false, prefetch: false })
      const { vm, restored } = await bootWithTemplate(
        { ...machine, memoryMiB, distro: new BaseDisk(base) },
        template,
      )
      try {
        const matched = memoryMiB === packMemory
        assert.equal(restored, matched)
        await check(vm, app)
        assert.equal(packs, matched ? 1 : 0)
        if (!matched) assert(ranges > 0)
        const startupRanges = ranges
        const result = await vm.exec(
          '/usr/local/bin/node',
          [
            '--eval',
            `
          const locales=['ca-ES','es-ES','de-DE','ar-EG','fr-FR','ja-JP','zh-CN','en-IN']
          const dates=locales.map(lang=>new Intl.DateTimeFormat(lang,{timeZone:'Europe/Madrid',dateStyle:'long'}).format(0))
          if(new Set(dates).size<6 || Intl.DateTimeFormat.supportedLocalesOf(locales).length!==locales.length)process.exit(1)
        `,
          ],
          { signal: AbortSignal.timeout(60000) },
        )
        assert.equal(result.exitCode, 0, result.stderr)
        console.log(
          JSON.stringify({
            memoryMiB,
            packMemory,
            packs,
            startupRanges,
            ranges,
            restored,
          }),
        )
      } finally {
        await vm.stop()
      }
    } finally {
      globalThis.fetch = fetch
    }
  }
}
if (import.meta.main) await main()
