// Real review panel, nested frame and service worker. Hold one synthetic
// response past the owner's deadline, then release it after retry.
import assert from 'node:assert/strict'
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { buildSync } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { serveReview } from '../packaging/review-server.mjs'
import { copyPreviewAssets } from '../packages/session/src/assets.mjs'
import type { mountPreview } from '../packages/session/src/preview.ts'
import { outputDirectory } from './fixture.mjs'

declare global {
  interface Window {
    fixture: {
      mode: 'ok' | 'stall' | 'failure' | 'guest-error'
      cancelled: boolean
      release?: () => void
      mount: typeof mountPreview
      mountStopped: () => void
    }
  }
}
outputDirectory()
assert.ok(lstatSync('.potty-dev').isDirectory())
const root = mkdtempSync(resolve('.potty-dev', 'preview-refresh-'))
const host = join(root, 'host')
const preview = join(root, 'preview')
let browser: Browser | undefined
let lab: Awaited<ReturnType<typeof serveReview>> | undefined
try {
  mkdirSync(host)
  await copyPreviewAssets(preview, { hostOrigin: 'https://owner.invalid' })
  for (const [file, entry] of [
    ['__potty/entry', 'preview-entry'],
    ['__potty/shell', 'preview-shell'],
    ['potty-sw', 'preview-sw'],
  ] as const)
    buildSync({
      entryPoints: ['packages/session/src/' + entry + '.ts'],
      bundle: true,
      format: 'iife',
      outfile: join(preview, file + '.js'),
    })
  copyFileSync('apps/review/review.css', join(host, 'review.css'))
  writeFileSync(
    join(host, 'index.html'),
    '<!doctype html><meta charset=utf-8><title>Test</title><link rel="stylesheet" href="/review.css"><main style="display:flex;height:85vh"></main><script type="module" src="/main.js"></script>',
  )
  buildSync({
    stdin: {
      contents: `
      import {createRoot} from 'react-dom/client'
      import {Display} from './apps/review/src/Display.tsx'
      import {Workbench} from './apps/review/src/Workbench.tsx'
      import {mountPreview} from './packages/session/src/preview.ts'
      const state=window.fixture={mode:'ok', cancelled:false,mount:mountPreview}
      const config={preview:'http://{slot}.localhost:'+location.port}
      let counter=0
      const env={
        manifest:{services:{}},
        state:'ready', signal:new AbortController().signal,
        services:()=>[], unavailableServices:()=>[],
        async fetch(request) {
          const mode=state.mode, page=++counter
          if(mode==='stall') {
            request.signal.addEventListener('abort',()=>state.cancelled=true,{once:true})
            await new Promise(resolve=>state.release=resolve)
          }
          if(mode==='failure') throw Error('Synthetic transport failure')
          return new Response('<h1>Display '+page+'</h1>', {
            headers:{'content-type':'text/html','x-potty-transport-error':'1'},
            status:mode==='guest-error'?502:200
          })
        }
      }
      createRoot(document.querySelector('main')).render(
        <Display config={config} run={{env}} target={{}} select={()=>{}} notify={console.error} />
      )
      // Linux can stop between start() and the first effects of its panes.
      state.mountStopped=()=>{
        const stopped={
          manifest:{services:{api:{port:3000}},preview:{service:'api'},editable:[]},
          state:'failed', signal:AbortSignal.abort(),
          services:()=>['api'], unavailableServices:()=>[],
          get workspace(){throw Error('Environment is not ready')}
        }
        const box=document.createElement('section')
        box.id='stopped'
        document.body.append(box)
        createRoot(box).render(
          <Workbench run={{env:stopped}} open={()=>{}} restart={()=>{}} notifyDirty={()=>{}} />
        )
      }`,
      resolveDir: process.cwd(),
      loader: 'tsx',
    },
    jsx: 'automatic',
    bundle: true,
    format: 'esm',
    define: { 'process.env.NODE_ENV': '"production"' },
    outfile: join(host, 'main.js'),
  })
  lab = await serveReview(root)
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: root, TMPDIR: root, PATH: process.env.PATH, LANG: 'C.UTF-8' },
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    ],
  })
  const page = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(7500)
  await page.clock.install()
  await page.goto(lab.origin)
  const app = page.frameLocator('main iframe').frameLocator('iframe')
  const refresh = page.getByRole('button', { name: 'Refresh preview' })
  const retry = page.getByRole('button', { name: 'Try again' })
  async function connected(n: number) {
    await app.getByRole('heading', { name: 'Display ' + n }).waitFor()
    await page.locator('.dot.connected').waitFor({ state: 'attached' })
    assert.ok(await refresh.isEnabled())
    return page
      .locator('main iframe')
      .evaluate((node: HTMLIFrameElement) => new URL(node.src).origin)
  }
  const initial = await connected(1)
  await refresh.click()
  assert.equal(await connected(2), initial)
  await page.evaluate(() => (window.fixture.mode = 'stall'))
  await refresh.click()
  await page.waitForFunction(() => !!window.fixture.release)
  assert.ok(await refresh.isDisabled())
  assert.ok(await page.locator('.loading').isVisible())
  assert.equal(await page.locator('.dot.connected').count(), 0)
  await page.clock.fastForward(61000)
  await retry.waitFor()
  assert.match(await page.getByRole('alert').innerText(), /timed out/)
  assert.ok(await page.evaluate(() => window.fixture.cancelled))
  assert.equal(await page.locator('main iframe').count(), 0)
  await page.evaluate(() => (window.fixture.mode = 'ok'))
  await retry.click()
  const replacement = await connected(4)
  assert.notEqual(replacement, initial)
  await page.evaluate(() => window.fixture.release!())
  assert.equal(await connected(4), replacement)
  // An HTTP error from the guest is an inspectable page. A failed
  // transport is a disconnected display and must offer a new origin.
  await page.evaluate(() => (window.fixture.mode = 'guest-error'))
  await refresh.click()
  assert.equal(await connected(5), replacement)
  await page.evaluate(() => (window.fixture.mode = 'failure'))
  await refresh.click()
  await retry.waitFor()
  assert.match(
    await page.getByRole('alert').innerText(),
    /could not be displayed/,
  )
  await page.evaluate(() => (window.fixture.mode = 'ok'))
  await retry.click()
  assert.notEqual(await connected(7), replacement)
  await page.evaluate(() => window.fixture.mountStopped())
  const stopped = page.locator('#stopped')
  await stopped.getByText('Environment is not ready').waitFor()
  assert.ok(await stopped.getByRole('button', { name: 'Files' }).isVisible())
  assert.equal(
    await stopped.getByRole('button', { name: 'New shell' }).count(),
    0,
  )
  // A host can start another refresh from a synchronous abort listener.
  // Revision 2 is superseded before the shell sees it. Only 3 may settle.
  await page.evaluate(async () => {
    const entered = Promise.withResolvers<void>()
    let first = true
    const view = window.fixture.mount(document.body, {
      origin: 'http://' + crypto.randomUUID() + '.localhost:' + location.port,
      environment: {
        signal: new AbortController().signal,
        async fetch(request) {
          if (!first) return new Response('Recovered')
          first = false
          entered.resolve()
          return new Promise<Response>((_, reject) => {
            request.signal.addEventListener('abort', () => {
              view.refresh()
              reject(Error('Aborted'))
            })
          })
        },
      },
    })
    try {
      await Promise.race([entered.promise, view.ready])
      view.refresh()
      await view.ready
    } finally {
      view.dispose()
    }
  })
  assert.deepEqual(errors, [])
  console.log(
    'Refresh, timeout, cancellation, late response, fresh-origin retry and a stopped guest verified',
  )
} finally {
  await browser?.close()
  await lab?.close()
  rmSync(root, { force: true, recursive: true })
}
