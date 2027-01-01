// Exercise disposable origins without a VM. These are the SDK source
// entries and production isolation policy with an entirely synthetic app.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { buildSync } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { serveReview } from '../packaging/review-server.mjs'
import { copyPreviewAssets } from '../packages/session/src/assets.mjs'
import type { Preview } from '../packages/session/src/preview.ts'
import { assertDisplays } from './preview-cleanup-state.ts'

declare global {
  interface Window {
    test: {
      open(tab?: boolean): Promise<string>
      view: Preview
      reset(): void
      pending: number
      requests: string[]
      closed: boolean
    }
  }
}

const root = mkdtempSync(join(tmpdir(), 'potty-preview-lifecycle-'))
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
    ['__potty/ws', 'review-ws-shim'],
    ['potty-sw', 'preview-sw'],
  ] as const)
    buildSync({
      entryPoints: ['packages/session/src/' + entry + '.ts'],
      bundle: true,
      format: 'iife',
      outfile: join(preview, file + '.js'),
    })
  writeFileSync(
    join(host, 'index.html'),
    '<!doctype html><meta charset=utf-8><title>Test</title><main></main><script type="module" src="/main.js"></script>',
  )
  buildSync({
    stdin: {
      contents: `
      import {mountPreview,openPreviewTab} from './packages/session/src/preview.ts'
      const root=document.querySelector('main')
      let life
      window.test={
        pending:0,
        requests:[],
        async open(tab=false) {
          const site='http://'+crypto.randomUUID()+'.localhost:'+location.port
          life=new AbortController()
          const environment={
            signal:life.signal,
            async fetch(request) {
              const path=new URL(request.url).pathname
              if(path==='/hang') {
                window.test.pending++
                return new Promise((_,reject)=>{
                  request.signal.addEventListener('abort',()=>{
                    window.test.pending--
                    reject(Error('cancelled'))
                  },{once:true})
                })
              }
              window.test.requests.push(request.method+' '+path)
              if(path==='/moved') return new Response(null,{status:302,headers:{location:'/nested/page?q=1'}})
              if(path==='/nested/page') return new Response('<!doctype html><h1>Moved</h1><script src="relative.js"></script><form method="post" action="/save"><input name="note" value="kept"><button>Save</button></form>',{headers:{'content-type':'text/html'}})
              if(path==='/nested/relative.js') return new Response('document.body.dataset.relative="loaded"',{headers:{'content-type':'text/javascript'}})
              return new Response('<!doctype html><h1>Loaded</h1><a href="/page">Navigate</a>',{headers:{'content-type':'text/html'}})
            }
          }
          const options={environment,origin:site}
          this.view=tab?openPreviewTab(options):mountPreview(root,options)
          this.closed=false
          this.view.closed.then(()=>this.closed=true)
          await this.view.ready
          return site
        },
        reset(){life.abort()}
      }
    `,
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: 'esm',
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
  const context = await browser.newContext()
  context.setDefaultTimeout(5000)
  const errors: string[] = []
  context.on('weberror', (event) => errors.push(event.error().message))
  const page = await context.newPage()
  await page.goto(lab.origin)
  const launch = () => page.evaluate(() => window.test.open())
  async function tab() {
    const [popup, origin] = await Promise.all([
      page.waitForEvent('popup'),
      page.evaluate(() => window.test.open(true)),
    ])
    return { popup, origin }
  }
  async function registrations(origin: string, popup: boolean) {
    // Browser partitions separate a top-level popup from a third-party
    // embed. Probe with a static resource in the same partition.
    const url = origin + '/__potty/entry.js'
    const list = async () =>
      (await navigator.serviceWorker.getRegistrations()).map((r) => r.scope)
    if (popup) {
      const probe = await context.newPage()
      try {
        await probe.goto(url)
        return await probe.evaluate(list)
      } finally {
        await probe.close()
      }
    }
    const [frame] = await Promise.all([
      page.waitForEvent('framenavigated', (frame) => frame.url() === url),
      page.evaluate((url) => {
        const probe = document.createElement('iframe')
        probe.id = 'inspection'
        probe.src = url
        document.body.append(probe)
      }, url),
    ])
    try {
      return await frame.evaluate(list)
    } finally {
      await page.evaluate(() => document.querySelector('#inspection')!.remove())
    }
  }
  async function gone(label: string, origin: string, popup = false) {
    await delay(500)
    await assertDisplays(context, [])
    const scopes = await registrations(origin, popup)
    assert.deepEqual(scopes, [], label + ' left a registered service worker')
    console.log(label, 'no registration or controlled clients')
  }
  const embedded = page.frameLocator('main iframe').frameLocator('iframe')
  const first = await launch()
  await assertDisplays(context, [first])
  assert.deepEqual(await registrations(first, false), [first + '/'])
  await embedded.locator('h1').evaluate(() => {
    void fetch('/hang').catch(() => {})
  })
  await page.waitForFunction(() => window.test.pending === 1)
  await embedded.getByRole('link').click()
  await embedded.getByText('Loaded').waitFor()
  await page.waitForFunction(() => window.test.pending === 0)
  await embedded.locator('h1').evaluate(() => {
    void fetch('/hang').catch(() => {})
  })
  await page.waitForFunction(() => window.test.pending === 1)
  const old = page.frames().find((frame) => frame.parentFrame()?.parentFrame())
  await Promise.all([
    page.waitForEvent('framedetached', (frame) => frame === old),
    page.evaluate(() => {
      window.test.view.refresh()
      if (window.test.pending) throw Error('Refresh left request active')
    }),
  ])
  await embedded.getByText('Loaded').waitFor()
  await assertDisplays(context, [first])
  await embedded.locator('h1').evaluate(() => {
    void fetch('/hang').catch(() => {})
  })
  await page.waitForFunction(() => window.test.pending === 1)
  await page.evaluate(() => {
    window.test.view.dispose()
    if (window.test.pending) throw Error('Dispose left request active')
  })
  await gone('Refresh then dispose', first)
  const next = await launch()
  await page.evaluate(() => window.test.reset())
  await gone('Reset', next)
  const opened = await tab()
  await opened.popup
    .frameLocator('iframe')
    .locator('h1')
    .evaluate(() => {
      void fetch('/hang').catch(() => {})
    })
  await page.waitForFunction(() => window.test.pending === 1)
  await opened.popup.close()
  await page.waitForFunction(() => window.test.closed && !window.test.pending)
  await gone('Popup close', opened.origin, true)
  const second = await tab()
  await page.evaluate(() => window.test.reset())
  if (!second.popup.isClosed()) await second.popup.waitForEvent('close')
  await gone('Popup reset', second.origin, true)
  const navigation = await launch()
  await page.reload()
  await gone('Owner page navigation', navigation)
  const shell = await launch()
  await page.evaluate(() => {
    window.test.view.frame!.src += 'entry.js'
  })
  await page.waitForFunction(() => window.test.closed)
  await gone('Display navigation', shell)
  const inert = await page.evaluate(async () => {
    const iframe = document.createElement('iframe')
    const origin =
      location.protocol +
      '//' +
      crypto.randomUUID() +
      '.localhost:' +
      location.port
    iframe.src = origin + '/__potty/'
    const loaded = new Promise<void>(
      (resolve) => (iframe.onload = () => resolve()),
    )
    document.body.append(iframe)
    await loaded
    return origin
  })
  await gone('Frame without an owner handshake', inert)
  // A redirected document must resolve its own relative URLs.
  const moved = await launch()
  await embedded.locator('h1').evaluate(() => {
    location.href = '/moved#section'
  })
  await embedded.getByText('Moved').waitFor()
  await embedded.locator('body[data-relative=loaded]').waitFor()
  assert.equal(
    await embedded.locator('h1').evaluate(() => location.href),
    moved + '/nested/page?q=1#section',
  )
  // The loader cannot repeat a form body. Refuse it before the guest.
  await page.evaluate(() => {
    window.test.requests = []
  })
  await embedded.getByRole('button').click()
  await embedded.getByText('Use same-origin fetch').waitFor()
  assert.deepEqual(await page.evaluate(() => window.test.requests), [])
  await page.evaluate(() => window.test.view.dispose())
  await gone('Redirect and refused form', moved)
  const writes = await launch()
  await page.evaluate(() => {
    window.test.requests = []
  })
  const statuses = await embedded.locator('h1').evaluate(async () => {
    const send = async (init: RequestInit) =>
      (await fetch('/note', { method: 'POST', body: 'text', ...init })).status
    const results = [
      await send({}),
      await send({ keepalive: true }),
      await send({ mode: 'no-cors' }),
    ]
    if (!navigator.sendBeacon('/beacon', 'text')) throw Error('No beacon')
    return results
  })
  assert.deepEqual(statuses, [200, 200, 200])
  await page.waitForFunction(() =>
    window.test.requests.includes('POST /beacon'),
  )
  await page.evaluate(() => window.test.view.dispose())
  await gone('Keepalive and beacon writes', writes)
  const denied = await launch()
  await embedded.locator('h1').evaluate(async () => {
    await navigator.serviceWorker
      .register('/potty-sw.js', { scope: '/secondary/' })
      .catch(() => {})
  })
  await delay(250)
  assert.deepEqual(await registrations(denied, false), [denied + '/'])
  await page.evaluate(() => window.test.view.dispose())
  await gone('Non-root registration attempt', denied)
  // Model an install that completed after the disposable shell vanished.
  const late = await context.newPage()
  await late.goto(denied + '/__potty/entry.js')
  await late.evaluate(async () => {
    await navigator.serviceWorker.register('/potty-sw.js', { scope: '/' })
  })
  await late.close()
  await gone('Install without a remaining shell', denied, true)
  assert.deepEqual(errors, [])
} finally {
  await browser?.close()
  await lab?.close()
  rmSync(root, { recursive: true, force: true })
}
