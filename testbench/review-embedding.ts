// A non-React editor and its trusted, same-origin detached panel. Both
// documents import the packed SDK. Only the opener owns the provider.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildSync } from 'esbuild'
import { chromium, type Browser, type Page } from 'playwright-core'
import { serveReview } from '../packaging/review-server.mjs'
import { assertDisplays } from './preview-cleanup-state.ts'

declare global {
  interface Window {
    testEditor: {
      detach(): void
      wrongDocument(): string
      open(service: string): Promise<string>
      refresh(): Promise<void>
      unmount(): Promise<void>
      calls: string[]
    }
  }
}

const root = mkdtempSync(join(tmpdir(), 'potty-editor-'))
const env = {
  HOME: root,
  TMPDIR: root,
  PATH: process.env.PATH,
  LANG: 'C.UTF-8',
  npm_config_offline: 'true',
}
const options = { cwd: root, env }
const host = join(root, 'host/editor/boards/42')
let lab: Awaited<ReturnType<typeof serveReview>> | undefined
let browser: Browser | undefined
try {
  execFileSync(
    'pnpm',
    ['--filter', '@potty/session', 'pack', '--pack-destination', root],
    { env },
  )
  const archive = readdirSync(root).find((file) => file.endsWith('.tgz'))
  assert.ok(archive)
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({
      private: true,
      type: 'module',
      dependencies: { '@potty/session': 'file:./' + archive },
    }),
  )
  execFileSync(
    'pnpm',
    ['install', '--offline', '--ignore-scripts', '--no-frozen-lockfile'],
    options,
  )
  writeFileSync(
    join(root, 'install.mjs'),
    `
    import { copyPreviewAssets } from '@potty/session/assets'
    await copyPreviewAssets('preview', { hostOrigin: 'https://owner.invalid' })
  `,
  )
  execFileSync(process.execPath, ['install.mjs'], options)
  mkdirSync(host, { recursive: true })
  for (const file of ['index.html', 'pane.html'])
    writeFileSync(
      join(host, file),
      '<!doctype html><meta charset=utf-8><title>Editor</title><main></main><script type=module src="./app.js"></script>',
    )
  writeFileSync(
    join(root, 'app.ts'),
    `
    import { mountPreview, type PreviewOptions, type Preview } from '@potty/session/preview'

    const calls: string[] = []
    const lifetime = new AbortController()
    window.addEventListener('pagehide', () => lifetime.abort(), { once: true })
    const environment: PreviewOptions['environment'] = window.opener
      ? window.opener.testEditor.environment
      : {
          signal: lifetime.signal,
          async fetch(request: Request, service?: string) {
            calls.push(service + ' ' + request.url)
            return new Response('<h1>' + service + '</h1>', {
              headers: { 'content-type': 'text/html' },
            })
          }
        }
    const origin = () => 'http://' + crypto.randomUUID() + '.localhost:' + location.port
    let pane: Window
    let view: Preview
    let scope: AbortController
    Object.assign(window, { testEditor: {
      environment, calls,
      detach() { pane = window.open('./pane.html', '_blank')! },
      wrongDocument() {
        try {
          const preview = mountPreview(pane.document.querySelector('main')!, {
            origin: origin(), environment,
          })
          preview.dispose()
          return 'accepted'
        } catch (error) {
          return String(error)
        }
      },
      async open(service: string) {
        const site = origin()
        scope = new AbortController()
        view = mountPreview(document.querySelector('main')!, {
          environment, service, signal: scope.signal, origin: site, path: '/status'
        })
        await view.ready
        return site
      },
      refresh() { view.refresh(); return view.ready },
      unmount() { scope.abort(); return view.closed }
    } })
  `,
  )
  execFileSync(
    resolve('node_modules/.bin/tsc'),
    [
      '--strict',
      '--target',
      'es2024',
      '--module',
      'nodenext',
      '--noEmit',
      'app.ts',
    ],
    { ...options, stdio: 'inherit' },
  )
  buildSync({
    absWorkingDir: root,
    entryPoints: ['app.ts'],
    outfile: join(host, 'app.js'),
    bundle: true,
    format: 'esm',
  })
  lab = await serveReview(root)
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env,
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    ],
  })
  const context = await browser.newContext()
  context.setDefaultTimeout(5000)
  const errors: string[] = []
  const displays: string[] = []
  context.on('weberror', (event) => errors.push(event.error().message))
  context.on('request', (request) => {
    const url = new URL(request.url())
    if (url.hostname.endsWith('.localhost')) displays.push(url.origin)
  })
  const page = await context.newPage()
  await page.goto(lab.origin + '/editor/boards/42/')
  const [pane] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(() => window.testEditor.detach()),
  ])
  await pane.waitForLoadState()
  const calls = () => page.evaluate(() => window.testEditor.calls)
  assert.match(
    await page.evaluate(() => window.testEditor.wrongDocument()),
    /mountPreview.*own document/i,
  )
  assert.equal(await pane.locator('iframe').count(), 0)
  assert.deepEqual(displays, [])
  assert.deepEqual(await calls(), [])
  const show = async (target: Page, service: string) => {
    const origin = await target.evaluate(
      (name) => window.testEditor.open(name),
      service,
    )
    await target
      .frameLocator('main iframe')
      .frameLocator('iframe')
      .getByRole('heading', { name: service, exact: true })
      .waitFor()
    return origin
  }
  const main = await show(page, 'api')
  const detached = await show(pane, 'docs')
  await assertDisplays(context, [main, detached])
  await pane.evaluate(() => window.testEditor.refresh())
  await pane.evaluate(() => window.testEditor.unmount())
  await assertDisplays(context, [main])
  const next = await show(pane, 'api')
  assert.notEqual(next, detached)
  await assertDisplays(context, [main, next])
  await pane.reload()
  await assertDisplays(context, [main])
  const restored = await show(pane, 'docs')
  assert.deepEqual(new Set(displays), new Set([main, detached, next, restored]))
  assert.deepEqual(
    await calls(),
    ['api', 'docs', 'docs', 'api', 'docs'].map(
      (name) => name + ' http://localhost/status',
    ),
  )
  // The trusted owner aborts its provider before navigating. The detached
  // document releases its display while the panel itself stays open.
  await page.reload()
  await pane.locator('iframe').waitFor({ state: 'detached' })
  await assertDisplays(context, [])
  assert.deepEqual(errors, [])
  console.log(
    'Packed SDK kept editor and detached panel lifetimes separate and released both displays on provider abort',
  )
} finally {
  await browser?.close()
  await lab?.close()
  rmSync(root, { recursive: true, force: true })
}
