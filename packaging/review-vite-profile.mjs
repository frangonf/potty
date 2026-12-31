// Run only from a reviewed checkout with the pinned kernel and Vite image.
// No PR artifact, saved state, host filesystem or network provider.
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { buildDiskPlan } from './review-disk.mjs'
import { buildReviewWarm } from './review-warm.mjs'
import { GUEST_BUILD } from '../packages/protocol/src/files.ts'
import { reviewManifest } from '../packages/protocol/src/review.ts'
import {
  openReviewDisk,
  validateDisk,
} from '../packages/session/src/review-disk.ts'
import {
  IMAGE_BLOCK,
  IMAGE_REQUEST,
} from '../packages/session/src/app-limits.ts'

const sha256 =
  '48e7be9037b8bd5a0cccb6fcb340b0947051ef89807d0c32ff5c9c7eda550cc4'
const bytes = 78938112
export function trustedImage(image) {
  if (image.length !== bytes || hash('sha256', image) !== sha256)
    throw Error('Expected the pinned review Vite image')
  return image
}

// Minimize range requests, then bytes. Try all legal endings (at most
// 128 blocks) for the next range using the best plan for each suffix.
export function viteRanges(blocks) {
  const offsets = [...blocks.keys()].sort((a, b) => a - b)
  const plan = []
  plan[offsets.length] = { calls: 0, size: 0 }
  for (let i = offsets.length - 1; i >= 0; i--) {
    const offset = offsets[i]
    if (!Number.isSafeInteger(offset) || offset < 0 || offset % IMAGE_BLOCK)
      throw Error('Invalid image offset')
    let phase = Infinity
    for (let j = i; j < offsets.length; j++) {
      const length = offsets[j] - offset + IMAGE_BLOCK
      if (length > IMAGE_REQUEST) break
      phase = Math.min(phase, blocks.get(offsets[j]))
      const calls = plan[j + 1].calls + 1
      const size = plan[j + 1].size + length
      const best = plan[i]
      if (
        !best ||
        calls < best.calls ||
        (calls === best.calls && size <= best.size)
      )
        plan[i] = { calls, size, next: j + 1, offset, length, phase }
    }
  }
  if (!plan[0].calls || plan[0].calls > 512 || plan[0].size > 64 * 1024 * 1024)
    throw Error('Trace exceeds the review prefetch budget')
  // Schedule by phase, then by offset. Filesystem reads within a phase race.
  const ranges = []
  for (let i = 0; i < offsets.length; i = plan[i].next) ranges.push(plan[i])
  return ranges
    .sort((a, b) => a.phase - b.phase)
    .map(({ offset, length }) => [offset, length])
}

const node = '/usr/local/bin/node'
const runtime = reviewManifest({
  version: 1,
  runtime: 'node',
  memoryMiB: 512,
  network: 'offline',
  services: {
    api: {
      argv: [node, 'server.mjs'],
      port: 3000,
      paths: ['/api'],
      health: '/api/value',
    },
    vite: {
      argv: [node, '/opt/vite/serve.mjs'],
      port: 5173,
      paths: ['/'],
      health: '/',
      dependsOn: ['api'],
    },
  },
  preview: { service: 'api' },
  development: 'vite',
  editable: ['Card.jsx'],
})
const files = Object.entries({
  'server.mjs': `
    import http from 'node:http'
    import { DatabaseSync } from 'node:sqlite'
    const db = new DatabaseSync(':memory:')
    http.createServer((_, res) => res.end(JSON.stringify(db.prepare('SELECT 1 AS value').get()))).listen(3000, '127.0.0.1')
  `,
  'index.html':
    '<!doctype html><script type="module" src="/main.jsx"></script>',
  'main.jsx': `
    import Card from './Card.jsx'
    import './style.css'
    export const view = <Card />
    if (import.meta.hot) import.meta.hot.accept('./Card.jsx', () => {})
  `,
  'Card.jsx': 'export default () => <b>Example</b>',
  'style.css': 'b { color: green }',
}).map(([name, text]) => ({
  path: 'server/' + name,
  bytes: new TextEncoder().encode(text),
}))

async function probe(kernel, read, phase = () => {}) {
  const { BaseDisk, createKernel } = await import('unkernel/web')
  const { installReview, runServices } =
    await import('../packages/session/src/review-runtime.ts')
  const distro = new BaseDisk({ identity: sha256, size: bytes, read })
  const vm = await createKernel({
    kernel,
    distro,
    worker: false,
    cpus: 1,
    memoryMiB: runtime.memoryMiB,
  })
  try {
    assert.equal(vm.stats().net, undefined)
    phase(1)
    await installReview(vm, files)
    phase(2)
    const owner = await runServices(vm, runtime, true)
    async function get(path) {
      const response = await vm.fetch('http://localhost:5173' + path, {
        signal: AbortSignal.timeout(30000),
      })
      assert.equal(response.status, 200, path)
      return response.text()
    }
    phase(3)
    assert.match(await get('/'), /\/@vite\/client/)
    assert.deepEqual(JSON.parse(await get('/api/value')), { value: 1 })
    const client = await get('/@vite/client')
    assert.match(client, /__vite_hmr/)
    const env = client.match(/import "(\/@fs\/opt\/vite\/[^"]+env\.mjs)"/)?.[1]
    assert.ok(env && (await get(env)).length)
    phase(4)
    assert.match(await get('/main.jsx'), /import.meta.hot.accept/)
    assert.match(await get('/style.css'), /green/)
    assert.match(await get('/Card.jsx'), /Example/)
    phase(5)
    await owner.write(
      'Card.jsx',
      new TextEncoder().encode('export default () => <b>Changed</b>'),
    )
    assert.match(await get('/Card.jsx?t=' + Date.now()), /Changed/)
  } finally {
    await vm.stop()
  }
}

async function trace(kernel, image) {
  let phase = 0
  const blocks = new Map()
  await probe(
    kernel,
    (offset, length) => {
      const from = offset - (offset % IMAGE_BLOCK)
      for (let i = from; i < offset + length; i += IMAGE_BLOCK)
        if (!blocks.has(i)) blocks.set(i, phase)
      return image.subarray(offset, offset + length)
    },
    (n) => {
      phase = n
    },
  )
  return { sha256, bytes, ranges: viteRanges(blocks) }
}

// A new reader and VM each time. Model only transfer volume and request
// counts. This CLI intercepts all host fetches and never opens a socket.
async function compare(kernel, image, profile) {
  const url = 'https://profile.invalid/base.erofs'
  const original = globalThis.fetch
  const results = {}
  try {
    for (const mode of ['ordinary', 'profiled', 'packed']) {
      const ranges = mode === 'ordinary' ? [] : profile.ranges
      const disk = validateDisk(
        buildDiskPlan(image, url, ranges),
        (path) => path,
      )
      const packed = mode === 'packed'
      const pack =
        packed && buildReviewWarm(image, disk, '/base.pack', runtime.memoryMiB)
      let requests = 0,
        transferred = 0
      globalThis.fetch = async (target, init) => {
        assert.equal(target, url)
        const range = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range)
        assert.ok(range)
        const start = Number(range[1]),
          end = Number(range[2])
        assert.ok(start <= end && end < bytes && end - start < IMAGE_REQUEST)
        requests++
        transferred += end - start + 1
        return new Response(image.subarray(start, end + 1), {
          status: 206,
          headers: {
            'Content-Range': 'bytes ' + start + '-' + end + '/' + bytes,
          },
        })
      }
      const { base, stats } = openReviewDisk(disk, {
        cache: false,
        prefetch: !packed,
      })
      if (packed)
        assert.ok(
          await base.prime(async (size) => {
            assert.equal(pack.bytes.length, size)
            requests++
            transferred += size
            return pack.bytes
          }),
        )
      await probe(kernel, base.read)
      assert.equal(transferred, stats.networkBytes)
      assert.equal(stats.cacheBytes, 0)
      results[mode] = { requests, bytes: transferred, reads: stats.reads }
      console.log(mode, JSON.stringify(results[mode]))
    }
    assert.ok(results.profiled.bytes < results.ordinary.bytes)
    assert.ok(results.profiled.requests < results.ordinary.requests)
    assert.ok(results.packed.requests < results.profiled.requests)
  } finally {
    globalThis.fetch = original
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { check: { type: 'boolean' }, compare: { type: 'boolean' } },
  })
  const base = process.env.POTTY_VITE_BASE
  if (!base || !/^\/nix\/store\/[a-z0-9]{32}-potty-review-vite$/.test(base))
    throw Error('Set POTTY_VITE_BASE to the reviewed Nix Vite image')
  const image = trustedImage(readFileSync(join(base, 'base.erofs')))
  const kernel = readFileSync(
    new URL(import.meta.resolve('unkernel/unkernel.wasm')),
  )
  assert.equal(hash('sha256', kernel), GUEST_BUILD)
  if (values.check || values.compare) {
    const profile = JSON.parse(
      readFileSync(
        new URL('./review-vite-profile.json', import.meta.url),
        'utf8',
      ),
    )
    assert.equal(profile.sha256, sha256)
    assert.equal(profile.bytes, bytes)
    if (values.check) assert.deepEqual(await trace(kernel, image), profile)
    if (values.compare) await compare(kernel, image, profile)
  } else console.log(JSON.stringify(await trace(kernel, image)))
}
