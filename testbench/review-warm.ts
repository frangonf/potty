// Memory never leaves this local, synthetic Playwright experiment. The only
// deliverable pack is assembled from verified, immutable disk ranges.
import assert from 'node:assert/strict'
import { trustedImage } from '../packaging/review-images.mjs'
import { hash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { setTimeout as delay } from 'node:timers/promises'
import { buildSync } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { BaseDisk, createKernel, encodeSnapshot } from 'unkernel/web'
import { GUEST_BUILD } from '../packages/protocol/src/files.ts'
import type { ReviewDisk } from '../packages/session/src/review-types.ts'
import { buildDiskPlan } from '../packaging/review-disk.mjs'
import { buildReviewWarm } from '../packaging/review-warm.mjs'
import { validateMemory, type exercise } from './review-warm-browser.ts'

const kernel = readFileSync(
  new URL(import.meta.resolve('unkernel/unkernel.wasm')),
)
assert.equal(hash('sha256', kernel), GUEST_BUILD)
const script = buildSync({
  entryPoints: ['testbench/review-warm-browser.ts'],
  platform: 'browser',
  format: 'esm',
  bundle: true,
  write: false,
}).outputFiles[0]!.text

type Runtime = 'node' | 'fastapi'
function trusted(backend: Runtime) {
  const { image, profile } = trustedImage(backend)
  const disk = buildDiskPlan(image, '/base.erofs', profile.ranges) as ReviewDisk
  const pack = buildReviewWarm(image, disk, '/base.pack')
  assert.ok(pack)
  return { image, disk, pack }
}

// No external files, work tree, host mounts, credentials, agents, services,
// terminal history or network backend. Only fixed commands, before any PR.
async function prepare(image: Buffer, backend: Runtime) {
  const start = performance.now()
  const sha = hash('sha256', image)
  const distro = new BaseDisk({
    identity: sha,
    size: image.length,
    read(offset, length) {
      return image.subarray(offset, offset + length)
    },
  })
  const vm = await createKernel({
    kernel,
    distro,
    worker: false,
    cpus: 1,
    memoryMiB: 384,
  })
  try {
    assert.equal(vm.stats().net, undefined)
    const result =
      backend === 'node'
        ? await vm.exec('/usr/local/bin/node', [
            '-e',
            "require('node:http');require('node:sqlite')",
          ])
        : await vm.exec('/usr/local/bin/python3', [
            '-c',
            'import fastapi, sqlite3, uvicorn',
          ])
    assert.equal(result.exitCode, 0)
    const identity = await vm.exec('/bin/cat', [
      '/proc/sys/kernel/random/boot_id',
    ])
    assert.equal(identity.exitCode, 0)
    const bootID = identity.stdout.trim()
    assert.equal(bootID.length, 36)
    const plain = encodeSnapshot(await vm.snapshot({ stop: true }))
    validateMemory(plain, sha)
    assert.ok(plain.length <= 128 * 1024 * 1024)
    const compressed = gzipSync(plain)
    assert.ok(compressed.length <= 64 * 1024 * 1024)
    return {
      compressed,
      info: {
        compressed: compressed.length,
        bytes: plain.length,
        sha256: hash('sha256', compressed),
      },
      boot: hash('sha256', bootID),
      prepareMs: Math.round(performance.now() - start),
    }
  } finally {
    await vm.stop()
  }
}

async function compare(browser: Browser, backend: Runtime) {
  const { image, disk, pack } = trusted(backend)
  const fixture = await prepare(image, backend)
  async function run(mode: 'memory' | 'ordinary' | 'pack' | 'mismatch') {
    // A brand-new browser context for each restore, no persistent profile.
    const context = await browser.newContext({ serviceWorkers: 'block' })
    try {
      const page = await context.newPage()
      const origin = 'https://warm.invalid'
      const errors: string[] = []
      let requests = 0,
        bytes = 0,
        next = 0
      page.on('pageerror', (e) => errors.push(e.message))
      await context.route('**/*', async (route) => {
        const req = route.request()
        const url = new URL(req.url())
        if (url.origin !== origin || req.method() !== 'GET') {
          errors.push('Unexpected request')
          return route.abort()
        }
        const headers = { 'Cache-Control': 'no-store' }
        switch (url.pathname) {
          case '/':
            return route.fulfill({
              contentType: 'text/html',
              body: '<title>Test</title>',
              headers,
            })
          case '/browser.mjs':
            return route.fulfill({
              contentType: 'text/javascript',
              body: script,
              headers,
            })
          case '/kernel':
            return route.fulfill({
              contentType: 'application/wasm',
              body: kernel,
              headers,
            })
          case '/fixture':
            if (mode === 'memory')
              return route.fulfill({
                contentType: 'application/octet-stream',
                body: fixture.compressed,
                headers,
              })
        }
        let body: Buffer
        let range: string | undefined
        if (url.pathname === '/base.pack' && mode === 'pack') body = pack.bytes
        else if (url.pathname === '/base.erofs') {
          const match = /^bytes=(\d+)-(\d+)$/.exec(req.headers().range ?? '')
          assert.ok(match)
          const start = Number(match[1]),
            end = Number(match[2])
          assert.ok(start >= 0 && end >= start && end < image.length)
          body = image.subarray(start, end + 1)
          range = 'bytes ' + start + '-' + end + '/' + image.length
        } else {
          errors.push('Unexpected asset')
          return route.abort()
        }
        bytes += body.length
        requests++
        if (mode === 'ordinary' || mode === 'pack') {
          // One shared 50 Mbit/s budget, 20 ms before each reply. A test
          // transport via Playwright adds its own transfer overhead.
          next =
            Math.max(next, performance.now() + 20) + (body.length * 8) / 50000
          await delay(Math.max(0, next - performance.now()))
        }
        await route.fulfill({
          contentType: 'application/octet-stream',
          body,
          status: range ? 206 : 200,
          headers: range ? { ...headers, 'Content-Range': range } : headers,
        })
      })
      await page.goto(origin)
      const config: Parameters<typeof exercise>[0] = {
        backend,
        disk,
        memory: mode === 'memory' ? fixture.info : undefined,
        template:
          mode === 'pack'
            ? pack.template
            : mode === 'mismatch'
              ? { ...pack.template, memoryMiB: 512 }
              : undefined,
      }
      const result = await page.evaluate(
        async ({ path, config }) => {
          const lib: { exercise: typeof exercise } = await import(path)
          return lib.exercise(config)
        },
        { path: '/browser.mjs', config },
      )
      assert.deepEqual(errors, [])
      return { ...result, requests, bytes }
    } finally {
      await context.close()
    }
  }
  const first = await run('memory')
  const second = await run('memory')
  assert(first.kind === 'memory' && second.kind === 'memory')
  const independentBoot =
    first.boot !== fixture.boot &&
    second.boot !== fixture.boot &&
    first.boot !== second.boot
  // Distinct samples cannot establish that all inherited state was reseeded.
  // This pin has no reviewed guarantee. No approval or export is possible.
  const compatibility = {
    preparedMs: fixture.prepareMs,
    sparseBytes: fixture.info.bytes,
    gzipBytes: fixture.info.compressed,
    decodeMs: [first.decodeMs, second.decodeMs],
    restoreMs: [first.restoreMs, second.restoreMs],
    firstProbeMs: [first.probeMs, second.probeMs],
    independentBoot,
    writableBootID: first.writable || second.writable,
    distinctUUIDs: first.uuid !== second.uuid,
    reseedVerified: false,
    distribution: 'blocked',
  }
  console.log(
    backend,
    'memory-only synthetic comparison',
    JSON.stringify(compatibility),
  )
  const ordinary = await run('ordinary')
  const packed = await run('pack')
  const fallback = await run('mismatch')
  assert(ordinary.kind === 'disk' && !ordinary.primed)
  assert(packed.kind === 'disk' && packed.primed)
  assert(fallback.kind === 'disk' && !fallback.primed)
  assert.ok(packed.requests < ordinary.requests)
  console.log(
    backend,
    'disk API comparison',
    JSON.stringify({ ordinary, packed, unshapedFallback: fallback }),
  )
}

const home = mkdtempSync(join(tmpdir(), 'potty-warm-'))
let browser: Browser | undefined
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND'],
  })
  console.log('Chromium', browser.version(), 'Unkernel', GUEST_BUILD)
  for (const name of process.argv.slice(2).length
    ? process.argv.slice(2)
    : ['node', 'fastapi']) {
    assert(name === 'node' || name === 'fastapi')
    await compare(browser, name)
  }
} finally {
  await browser?.close()
  rmSync(home, { recursive: true, force: true })
}
