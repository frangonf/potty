// One artifact, one unprivileged process. Invoke from a trusted Potty
// installation only, inside an expendable offline build runner.
import { hash, randomUUID } from 'node:crypto'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import type { Browser } from 'playwright-core'
import type { ReviewDisk } from '../packages/session/dist/environment.mjs'
import {
  MAX_REVIEW_BYTES,
  parseReview,
  serviceOrder,
} from '../packages/protocol/src/review.ts'
import { regular } from '../packages/session/src/node/review.mjs'
import { trustedImage } from '../packaging/review-images.mjs'
import { buildDiskPlan } from '../packaging/review-disk.mjs'
import { serveReview } from '../packaging/review-server.mjs'
import type { ProbeWindow } from './review-probe-page.ts'
import { outputDirectory } from './fixture.mjs'

function input(path: string) {
  if (
    !isAbsolute(path) ||
    !path.endsWith('.potty') ||
    realpathSync(path) !== path
  )
    throw Error()
  const bytes = regular(path, MAX_REVIEW_BYTES)
  if (!bytes.length) throw Error()
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length)
}

function reviewed(runtime: 'node' | 'fastapi') {
  const variable =
    runtime === 'node' ? 'POTTY_BRANCH_BASE' : 'POTTY_FASTAPI_BASE'
  const root = process.env[variable]
  // No evaluation, installation or download when the selected profile
  // is unavailable. The image directory is supplied only by the operator.
  if (!root || !isAbsolute(root)) throw Error()
  const file = lstatSync(join(root, 'base.erofs'))
  if (!file.isFile() || file.size > 256 * 1024 * 1024) throw Error()
  const { image, profile } = trustedImage(runtime, { [variable]: root })
  const disk = buildDiskPlan(
    image,
    '/runtime.erofs',
    profile.ranges,
  ) as ReviewDisk
  const ranges = new Map<string, [number, number]>()
  let start = 0
  for (const [length] of disk.ranges) {
    const end = start + length
    ranges.set('bytes=' + start + '-' + (end - 1), [start, end])
    start = end
  }
  return { image, disk, ranges }
}

async function probe() {
  const started = performance.now()
  const elapsed = () => Math.round(performance.now() - started)
  const report: Record<string, string | number | boolean> = { version: 1 }
  let phase = 'input'
  let home: string | undefined
  let browser: Browser | undefined
  let lab: Awaited<ReturnType<typeof serveReview>> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let expired = false,
    denied = false,
    crashed = false,
    cleaned = true
  try {
    // Do not resolve the page, compiler config, browser or scratch space
    // relative to the build's current working directory.
    process.chdir(resolve(import.meta.dirname, '..'))
    const { values } = parseArgs({
      options: {
        artifact: { type: 'string' },
        sha256: { type: 'string' },
        runtime: { type: 'string' },
        'timeout-ms': { type: 'string', default: '120000' },
      },
    })
    const { artifact, sha256, runtime } = values
    const limit = Number(values['timeout-ms'])
    if (
      !artifact ||
      !sha256 ||
      !/^[a-f0-9]{64}$/.test(sha256) ||
      (runtime !== 'node' && runtime !== 'fastapi') ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 300000
    )
      throw Error()
    const bytes = input(artifact)
    phase = 'digest'
    if (hash('sha256', bytes) !== sha256) throw Error()
    Object.assign(report, { sha256, bytes: bytes.length })
    phase = 'protocol'
    const { manifest } = parseReview(bytes)
    const active = serviceOrder(manifest, false)
    phase = 'runtime'
    if (manifest.runtime !== runtime) throw Error()
    const { image, disk, ranges } = reviewed(runtime)
    Object.assign(report, {
      protocol: manifest.version,
      runtime,
      imageSha256: disk.sha256,
      services: active.length,
      checked: 0,
      healthChecks: active.filter((name) => manifest.services[name]!.health)
        .length,
      developmentSkipped: !!manifest.development,
    })
    phase = 'browser'
    if (
      !process.getuid?.() ||
      (process.env.CHROME !== undefined && !isAbsolute(process.env.CHROME)) ||
      [
        'POTTY_PUBLISH_KEY',
        'POTTY_READ_KEY',
        'GITHUB_TOKEN',
        'POTTY_GITHUB_TOKEN',
      ].some((key) => key in process.env)
    )
      throw Error()
    // Deadlines are driver-owned. A broken or unresponsive renderer cannot
    // cancel the timer or keep the guest running by ignoring an AbortSignal.
    function remaining() {
      const ms = limit - elapsed()
      if (ms < 1 || expired) {
        expired = true
        throw Error()
      }
      return ms
    }
    timer = setTimeout(() => {
      expired = true
      void browser?.close().catch(() => {})
    }, remaining())
    outputDirectory()
    if (realpathSync('.potty-dev') !== resolve('.potty-dev')) throw Error()
    home = mkdtempSync(resolve('.potty-dev/probe-'))
    const host = join(home, 'host')
    mkdirSync(host)
    const { copyGuestAssets, copyPreviewAssets } =
      await import('../packages/session/dist/assets.mjs')
    await copyGuestAssets(join(host, 'potty'))
    await copyPreviewAssets(join(home, 'preview'), {
      hostOrigin: 'https://owner.invalid',
    })
    writeFileSync(
      join(host, 'index.html'),
      '<!doctype html><main></main><script type=module src=/runner.js></script>',
    )
    const { build } = await import('esbuild')
    await build({
      entryPoints: [join(import.meta.dirname, 'review-probe-page.ts')],
      bundle: true,
      format: 'esm',
      logLevel: 'silent',
      outfile: join(host, 'runner.js'),
    })
    lab = await serveReview(home)
    const { origin } = lab
    const display =
      'http://' + randomUUID() + '.localhost:' + new URL(origin).port
    const { chromium } = await import('playwright-core')
    browser = await chromium.launch({
      executablePath: process.env.CHROME,
      chromiumSandbox: true,
      timeout: Math.min(20000, remaining()),
      env: {
        HOME: home,
        PATH: process.env.PATH,
        TMPDIR: home,
        LANG: 'C.UTF-8',
      },
      args: [
        '--disable-background-networking',
        '--disable-quic',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--host-resolver-rules=MAP ' +
          new URL(display).hostname +
          ' 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
        // The static loopback server rejects proxy requests and CONNECT.
        '--proxy-server=' + origin,
        '--proxy-bypass-list=<-loopback>;' +
          new URL(origin).host +
          ';' +
          new URL(display).host,
      ],
    })
    remaining()
    const context = await browser.newContext({
      acceptDownloads: false,
      permissions: [],
    })
    const page = await context.newPage()
    page.setDefaultTimeout(remaining())
    page.on('pageerror', () => {
      crashed = true
    })
    page.on('crash', () => {
      crashed = true
    })
    page.on('download', (download) => {
      denied = true
      void download.cancel().catch(() => {})
    })
    page.on('dialog', (dialog) => {
      denied = true
      void dialog.dismiss().catch(() => {})
    })
    context.on('page', (additional) => {
      denied = true
      void additional.close().catch(() => {})
    })
    await context.routeWebSocket('**/*', (socket) => {
      denied = true
      void socket.close().catch(() => {})
    })
    const owner = new Set([
      '/',
      '/runner.js',
      '/potty/worker.mjs',
      '/potty/unkernel.wasm',
      '/potty/ghostty.wasm',
    ])
    const bootstrap = new Set([
      '/__potty/',
      '/__potty/shell.js',
      '/__potty/entry.js',
      '/potty-sw.js',
    ])
    const shim = readFileSync(join(home, 'preview/__potty/ws.js'))
    let loaded = false,
      offline = false
    await context.route('**/*', async (route) => {
      try {
        const request = route.request()
        const url = new URL(request.url())
        const path = url.pathname
        if (
          request.method() === 'GET' &&
          !url.search &&
          !url.username &&
          !url.password
        ) {
          if (url.origin === origin) {
            if (
              path === '/input' &&
              !loaded &&
              request.frame() === page.mainFrame()
            ) {
              loaded = true
              return await route.fulfill({
                body: bytes,
                contentType: 'application/octet-stream',
              })
            }
            if (path === disk.url) {
              const span = ranges.get(request.headers().range ?? '')
              if (span) {
                const [start, end] = span
                return await route.fulfill({
                  status: 206,
                  body: image.subarray(start, end),
                  contentType: 'application/octet-stream',
                  headers: {
                    'content-range':
                      'bytes ' + start + '-' + (end - 1) + '/' + image.length,
                  },
                })
              }
            }
            if (!offline && owner.has(path)) return await route.continue()
          }
          if (url.origin === display) {
            if (path === '/__potty/ws.js')
              return await route.fulfill({
                contentType: 'text/javascript',
                body: shim,
              })
            if (!offline && bootstrap.has(path)) return await route.continue()
          }
        }
        denied = true
        await route.abort()
      } catch {
        // The page can disappear while a range or navigation is in flight.
        await route.abort().catch(() => {})
      }
    })
    await page.goto(origin)
    phase = 'startup'
    const start = elapsed()
    await page.evaluate(
      (input) => (window as unknown as ProbeWindow).probe.start(input),
      { sha256, disk, services: active.length },
    )
    report.startupMs = elapsed() - start
    phase = 'readiness'
    const ready = elapsed()
    for (let i = 0; i < active.length; i++) {
      await page.evaluate(
        (index) => (window as unknown as ProbeWindow).probe.ready(index),
        i,
      )
      report.checked = i + 1
    }
    report.readinessMs = elapsed() - ready
    phase = 'document'
    const show = elapsed()
    await page.evaluate(
      (origin) => (window as unknown as ProbeWindow).probe.attach(origin),
      display,
    )
    offline = true
    await context.setOffline(true)
    await lab.close()
    await page.evaluate(() => (window as unknown as ProbeWindow).probe.render())
    const shell = page.mainFrame().childFrames()[0]
    const app = shell?.childFrames()[0]
    if (!app || new URL(app.url()).origin !== display) throw Error()
    // Only a boolean leaves the disposable document. Never collect text,
    // a screenshot, console messages, exceptions, URLs or terminal logs.
    await app.waitForFunction(
      () => {
        const body = document.body
        return (
          !navigator.onLine &&
          body &&
          document.readyState !== 'loading' &&
          body.checkVisibility({
            opacityProperty: true,
            visibilityProperty: true,
          }) &&
          (body.innerText.trim().length > 0 ||
            [
              ...body.querySelectorAll('img,svg,canvas,video,input,button'),
            ].some((element) => {
              const { width, height } = element.getBoundingClientRect()
              return (
                width > 0 &&
                height > 0 &&
                element.checkVisibility({
                  opacityProperty: true,
                  visibilityProperty: true,
                })
              )
            }))
        )
      },
      undefined,
      { timeout: Math.min(10000, remaining()) },
    )
    report.documentMs = elapsed() - show
    if (crashed) throw Error()
    phase = 'cleanup'
    const workers = page.workers()
    if (workers.length !== 1) throw Error()
    await Promise.all([
      workers[0]!.waitForEvent('close', {
        timeout: Math.min(5000, remaining()),
      }),
      page.evaluate(() => (window as unknown as ProbeWindow).probe.dispose()),
    ])
    if (page.workers().length) throw Error()
    remaining()
    phase = 'complete'
  } catch {
    // All details can contain PR-controlled text. Report only fixed phases.
  } finally {
    clearTimeout(timer)
    try {
      await browser?.close()
    } catch {
      cleaned = false
    }
    try {
      await lab?.close()
    } catch {
      cleaned = false
    }
    try {
      if (home) rmSync(home, { recursive: true, force: true })
    } catch {
      cleaned = false
    }
  }
  if (expired) phase = 'timeout'
  else if (denied) phase = 'policy'
  if (!cleaned) phase = 'cleanup'
  return {
    ...report,
    phase,
    status: phase === 'complete' ? 'passed' : 'failed',
    cleaned,
    durationMs: elapsed(),
  }
}
if (import.meta.main) {
  const result = await probe()
  console.log(JSON.stringify(result))
  if (result.status !== 'passed') process.exitCode = 1
}
