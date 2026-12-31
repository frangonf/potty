// One cold start on a fresh pair of loopback origins. Limit the combined
// response bodies from both servers, including requests by the guest worker.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { parseArgs } from 'node:util'
import { serveBranch } from '../packaging/branch-server.mjs'

// The smoke checks the packaged disk against this inventory. Compare its
// identity and planned reads without warming the disk before a cold start.
export function startupImage(
  image: { file: string; sha256: string; bytes: number; prefetchBytes: number },
  runtime: 'node' | 'fastapi',
  requireProfile: boolean,
) {
  const { file, sha256, bytes, prefetchBytes } = image
  assert.match(sha256, /^[0-9a-f]{64}$/)
  assert.equal(file, 'base.' + sha256.slice(0, 16) + '.erofs')
  assert.ok(Number.isSafeInteger(bytes) && bytes > 0)
  assert.ok(Number.isSafeInteger(prefetchBytes) && prefetchBytes >= 0)
  if (requireProfile)
    assert.ok(
      prefetchBytes > 0,
      `Missing pinned ${runtime} startup profile for ${sha256} (${bytes} bytes). Review the image and refresh its ranges.`,
    )
  if (prefetchBytes) {
    const name =
      runtime === 'node' ? 'branch-profile.json' : 'branch-fastapi-profile.json'
    const expected = JSON.parse(
      readFileSync(new URL('../packaging/' + name, import.meta.url), 'utf8'),
    )
    assert.equal(sha256, expected.sha256)
    assert.equal(bytes, expected.bytes)
    assert.equal(
      prefetchBytes,
      expected.ranges.reduce(
        (total: number, [, length]: [number, number]) => total + length,
        0,
      ),
    )
  }
  return {
    profile: prefetchBytes ? runtime : 'fallback',
    sha256,
    bytes,
    prefetchBytes,
  }
}

const bytesPerMs = 50_000_000 / 8 / 1000
let next = 0
const bytes = { image: 0, wasm: 0, other: 0 }
function shape(path: string) {
  const part = path.endsWith('.erofs')
    ? 'image'
    : path.endsWith('.wasm')
      ? 'wasm'
      : 'other'
  let ready = performance.now() + 20
  let timer: ReturnType<typeof setTimeout> | undefined
  return new Transform({
    transform(chunk, _, done) {
      const now = performance.now()
      next = Math.max(now, ready, next) + chunk.length / bytesPerMs
      ready = 0
      timer = setTimeout(() => {
        if (!this.destroyed) bytes[part] += chunk.length
        done(null, chunk)
      }, next - now)
    },
    destroy(error, done) {
      clearTimeout(timer)
      done(error)
    },
  })
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      fastapi: { type: 'boolean' },
      'require-profile': { type: 'boolean' },
    },
  })
  const runtime = values.fastapi ? 'fastapi' : 'node'
  const root = values.fastapi ? 'dist/branch-fastapi' : 'dist/branch'
  const inventory = JSON.parse(readFileSync(join(root, 'inputs.json'), 'utf8'))
  const image = startupImage(
    inventory.image,
    runtime,
    values['require-profile'] === true,
  )
  const { chromium } = await import('playwright-core')
  const lab = await serveBranch(root, shape)
  const home = mkdtempSync(join(tmpdir(), 'potty-startup-'))
  let browser
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROME,
      env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
      args: [
        '--no-proxy-server',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
      ],
    })
    const context = await browser.newContext()
    context.setDefaultTimeout(60000)
    const page = await context.newPage()
    const failed = Promise.withResolvers<never>()
    context.on('weberror', (event) => failed.reject(event.error()))
    const watch = <T>(step: Promise<T>) => Promise.race([step, failed.promise])
    await watch(page.goto(lab.host))
    assert.equal(page.workers().length, 0)
    const began = performance.now()
    const [preview] = await watch(
      Promise.all([
        page.waitForEvent('popup'),
        page.getByRole('button', { name: 'Start', exact: true }).click(),
      ]),
    )
    await watch(
      preview
        .frameLocator('iframe')
        .locator('ul li:nth-child(3):last-child')
        .waitFor(),
    )
    const firstDataMs = Math.round(performance.now() - began)
    const transferred = { ...bytes }
    const status = page.locator('#status').filter({ hasText: 'Server ready' })
    await watch(status.waitFor())
    const seconds = /^Server ready in ([\d.]+) s$/.exec(
      await status.innerText(),
    )
    assert(seconds)
    assert(transferred.image > 0 && transferred.wasm > 0)
    console.log(
      JSON.stringify({
        runtime,
        image,
        chromium: browser.version(),
        serverReadyMs: Math.round(Number(seconds[1]) * 1000),
        firstDataMs,
        bytes: transferred,
        targetMs: 10000,
        withinBudget: firstDataMs <= 10000,
      }),
    )
    await watch(page.getByRole('button', { name: 'Stop', exact: true }).click())
  } finally {
    await browser?.close()
    lab.close()
    rmSync(home, { recursive: true, force: true })
  }
}
