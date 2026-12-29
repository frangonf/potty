import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { verifyModule } from '../dist/runtime/packages/sidecar/vt.mjs'

// A dedicated browser with one page and one worker. Include every renderer
// used by this browser, even a spare renderer. These KiB are sampled totals,
// include shared pages and must not be interpreted as a worker heap or peak.
export function rendererRss(
  processes: { type: string; id: number }[],
  read: (ids: number[]) => number[],
) {
  const ids = processes
    .filter(({ type }) => type.toLowerCase() === 'renderer')
    .map((p) => p.id)
  assert(ids.length && new Set(ids).size === ids.length)
  assert(ids.every((id) => Number.isSafeInteger(id) && id > 0))
  const values = read(ids)
  assert.equal(values.length, ids.length)
  assert(values.every((rss) => Number.isSafeInteger(rss) && rss > 0))
  return {
    rendererCount: ids.length,
    rendererRssKiB: values.reduce((sum, rss) => sum + rss, 0),
  }
}

async function assets() {
  const sidecar = createRequire(
    new URL('../packages/sidecar/package.json', import.meta.url),
  )
  const ghostty = await readFile(sidecar.resolve('@gkoreli/ghostty-vt-js/wasm'))
  verifyModule(ghostty)
  const kernel = await readFile(
    new URL(import.meta.resolve('unkernel/unkernel.wasm')),
  )
  const worker = await build({
    entryPoints: [
      fileURLToPath(
        new URL('./browser-checkpoints-worker.ts', import.meta.url),
      ),
    ],
    format: 'esm',
    bundle: true,
    write: false,
    define: {
      VT_HASH: JSON.stringify(
        createHash('sha256').update(ghostty).digest('hex'),
      ),
    },
  })
  return new Map<string, [string, Buffer | string]>([
    [
      '/',
      ['text/html', '<!doctype html><title>Offline checkpoint fixture</title>'],
    ],
    ['/probe.mjs', ['text/javascript', worker.outputFiles[0]!.text]],
    ['/ghostty.wasm', ['application/wasm', ghostty]],
    ['/unkernel.wasm', ['application/wasm', kernel]],
  ])
}

// This function runs in the isolated page. The only messages it sends to the
// worker are replies containing numeric memory measurements.
function runWorker() {
  const { sampleRenderers } = globalThis as unknown as {
    sampleRenderers(): Promise<object>
  }
  return new Promise<object>((resolve, reject) => {
    const worker = new Worker('/probe.mjs', { type: 'module' })
    worker.onerror = (error) => {
      worker.terminate()
      reject(Error(error.message))
    }
    worker.onmessage = async ({ data }) => {
      if (data === 'measure') {
        try {
          worker.postMessage(await sampleRenderers())
        } catch {
          worker.terminate()
          reject(Error('Renderer measurement failed'))
        }
      } else {
        worker.terminate()
        resolve(data)
      }
    }
  })
}

async function experiment() {
  const files = await assets()
  const profile = await mkdtemp('/tmp/potty-checkpoints-')
  let browser, timeout
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROME,
      env: {
        HOME: profile,
        TMPDIR: profile,
        PATH: '/usr/bin:/bin',
        LANG: 'C.UTF-8',
      },
      args: ['--no-proxy-server', '--disable-background-networking'],
    })
    const cdp = await browser.newBrowserCDPSession()
    async function measure() {
      const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
      return rendererRss(processInfo, (ids) =>
        execFileSync('ps', ['-p', ids.join(','), '-o', 'rss='], {
          encoding: 'utf8',
          env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
          timeout: 3000,
        })
          .trim()
          .split(/\s+/)
          .map(Number),
      )
    }
    const page = await browser.newPage({
      offline: true,
      serviceWorkers: 'block',
    })
    // No listener or filesystem server. Fulfil the four exact requests from
    // memory on an intercepted, ephemeral loopback origin, even when offline.
    const origin = 'http://127.0.0.1'
    let unexpected = 0
    await page.context().route('**/*', async (route) => {
      const request = route.request()
      const url = new URL(request.url())
      const fixture = files.get(url.pathname)
      if (
        !fixture ||
        request.method() !== 'GET' ||
        url.href !== origin + url.pathname
      ) {
        unexpected++
        return route.abort()
      }
      files.delete(url.pathname)
      const [contentType, body] = fixture
      await route.fulfill({
        contentType,
        body,
        headers: {
          'Cache-Control': 'no-store',
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'require-corp',
          'Content-Security-Policy':
            "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'",
        },
      })
    })
    await page.goto(origin)
    assert.equal(await page.evaluate(() => navigator.onLine), false)
    await page.exposeFunction('sampleRenderers', measure)
    const before = await measure()
    const closed = page
      .waitForEvent('worker', { timeout: 60000 })
      .then((worker) => worker.waitForEvent('close', { timeout: 60000 }))
    const [result, worker] = await Promise.race([
      Promise.all([page.evaluate(runWorker), closed]),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(Error('Browser checkpoint deadline exceeded')),
          60000,
        )
      }),
    ])
    assert.equal(worker.url(), origin + '/probe.mjs')
    assert(
      'samples' in result && 'restores' in result && 'background' in result,
    )
    assert.equal(files.size, 0)
    assert.equal(unexpected, 0)
    assert.equal(page.workers().length, 0)
    return {
      chromium: browser.version(),
      platform: process.platform,
      arch: process.arch,
      before,
      ...result,
      afterTermination: await measure(),
    }
  } finally {
    clearTimeout(timeout)
    await browser?.close()
    await rm(profile, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  assert.equal(process.argv.length, 2, 'This experiment takes no arguments')
  console.log(JSON.stringify(await experiment(), null, 2))
}
