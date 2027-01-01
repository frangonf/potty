// Exercise two real private archives together in an external React project.
// The synthetic environment serves only HTML through the preview capability.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { buildSync } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { serveReview } from '../packaging/review-server.mjs'
import { assertDisplays } from './preview-cleanup-state.ts'

declare global {
  interface Window {
    example: {
      origins: string[]
      events: string[]
      calls: string[]
      tag: string
      service: string
      mode: 'normal' | 'stall' | 'failure' | 'no-origin'
      reuse: boolean
      pending: number
      cancelled: number
      render(visible?: boolean): void
      resume(): void
      owner: AbortController
      guest: AbortController
    }
  }
}

// TMPDIR may be inside the monorepo. Keep dependency resolution independent.
const temp = realpathSync(tmpdir())
const external = (temp + sep).startsWith(realpathSync('.') + sep)
  ? '/tmp'
  : temp
const root = realpathSync(mkdtempSync(join(external, 'potty-react-preview-')))
const host = join(root, 'host')
const env = {
  HOME: root,
  TMPDIR: root,
  PATH: process.env.PATH,
  LANG: 'C.UTF-8',
  npm_config_offline: 'true',
}
const consumer = `
import {StrictMode} from 'react'
import {createRoot} from 'react-dom/client'
import {ApplicationPreview} from './Example.tsx'
const root=createRoot(document.querySelector('main'))
const pending=[]
const test=window.example={
  origins:[],events:[],calls:[],tag:'initial',service:'notes',
  mode:'normal',reuse:false,pending:0,cancelled:0,
  guest:new AbortController(),owner:new AbortController(),
  resume(){ for(const release of pending.splice(0)) release() },
  render(visible=true){
    const tag=test.tag
    root.render(<StrictMode>
      <span id="tag">{tag}</span>
      {visible && <ApplicationPreview
        title="Embedded review"
        signal={test.owner.signal} environment={environment}
        service={test.service} path="/examples"
        createOrigin={()=>{
          if(test.mode==='no-origin') throw Error('Out of display slots')
          if(test.reuse) return test.origins.at(-1)
          const origin='http://'+crypto.randomUUID()+'.localhost:'+location.port
          test.origins.push(origin)
          return origin
        }}
        onStatus={event=>test.events.push(tag+' '+event.state)}
      />}
    </StrictMode>)
  }
}
const environment={
  get signal(){return test.guest.signal},
  async fetch(request, service){
    const count=test.calls.push(service+' '+request.url)
    if(test.mode==='failure') throw Error('Synthetic transport failure')
    if(test.mode==='stall'){
      test.pending++
      request.signal.addEventListener('abort',()=>{test.cancelled++},{once:true})
      await new Promise(resolve=>pending.push(resolve))
      test.pending--
    }
    return new Response('<h1>'+service+' '+count+'</h1>',{headers:{'content-type':'text/html'}})
  }
}
test.render()
`

function prepare() {
  assert.ok(!root.startsWith(realpathSync('.') + sep))
  execFileSync(
    'pnpm',
    [
      '--filter',
      '@potty/session',
      '--filter',
      '@potty/react',
      'pack',
      '--pack-destination',
      root,
    ],
    { env },
  )
  const modules = join(root, 'node_modules')
  for (const name of ['session', 'react']) {
    const archive = readdirSync(root).find(
      (item) => item.startsWith('potty-' + name + '-') && item.endsWith('.tgz'),
    )
    assert.ok(archive)
    const target = join(modules, '@potty', name)
    mkdirSync(target, { recursive: true })
    execFileSync(
      'tar',
      ['-xzf', join(root, archive), '--strip-components=1', '-C', target],
      { env },
    )
  }
  // Copy the locked React peer dependencies without workspace links.
  const source = createRequire(resolve('package.json'))
  for (const name of [
    'react',
    'react-dom',
    '@types/react',
    '@types/react-dom',
  ]) {
    const manifest = source.resolve(name + '/package.json')
    cpSync(dirname(manifest), join(modules, name), { recursive: true })
    const deps = createRequire(manifest)
    for (const dep of Object.keys(deps(manifest).dependencies ?? {})) {
      assert.ok(dep === 'scheduler' || dep === 'csstype')
      cpSync(dirname(deps.resolve(dep + '/package.json')), join(modules, dep), {
        recursive: true,
      })
    }
  }
  mkdirSync(host)
  writeFileSync(join(root, 'package.json'), '{"private":true,"type":"module"}')
  cpSync('examples/sdk-react-preview/Example.tsx', join(root, 'Example.tsx'))
  writeFileSync(
    join(root, 'check.tsx'),
    `
    import {PottyPreview, type PottyPreviewProps} from '@potty/react/preview'
    declare const props: PottyPreviewProps
    // @ts-expect-error The consumer must supply a fresh origin factory.
    const fixed: PottyPreviewProps = {...props, createOrigin:'https://fixed.invalid'}
    // @ts-expect-error Untrusted content cannot be supplied as HTML.
    const unsafe = <PottyPreview {...props} dangerouslySetInnerHTML={{__html:'html'}} />
    // @ts-expect-error The host cannot override the isolated frame's sandbox.
    const frame = <PottyPreview {...props} sandbox="" />
  `,
  )
  execFileSync(
    resolve('node_modules/.bin/tsc'),
    [
      '--strict',
      '--noEmit',
      '--target',
      'es2024',
      '--module',
      'esnext',
      '--moduleResolution',
      'bundler',
      '--jsx',
      'react-jsx',
      'Example.tsx',
      'check.tsx',
    ],
    { cwd: root, env, stdio: 'inherit' },
  )
  const result = buildSync({
    absWorkingDir: root,
    stdin: { contents: consumer, resolveDir: root, loader: 'tsx' },
    outfile: 'host/main.js',
    format: 'esm',
    bundle: true,
    jsx: 'automatic',
    metafile: true,
    define: { 'process.env.NODE_ENV': '"development"' },
  })
  const inputs = Object.keys(result.metafile.inputs).filter(
    (file) => file !== '<stdin>',
  )
  for (const file of inputs)
    assert.ok(realpathSync(join(root, file)).startsWith(root + sep))
  assert.deepEqual(
    inputs.filter((name) => name.startsWith('node_modules/@potty/')).sort(),
    [
      'node_modules/@potty/react/dist/preview.mjs',
      'node_modules/@potty/session/dist/preview.mjs',
    ],
  )
  writeFileSync(
    join(host, 'index.html'),
    '<!doctype html><meta charset=utf-8><title>Standalone display</title><main></main><script type=module src=/main.js></script>',
  )
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import {copyPreviewAssets} from '@potty/session/assets'
    await copyPreviewAssets('preview',{hostOrigin:'https://owner.invalid'})
  `,
    ],
    { cwd: root, env },
  )
}

let browser: Browser | undefined
let lab: Awaited<ReturnType<typeof serveReview>> | undefined
try {
  prepare()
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
  context.setDefaultTimeout(7500)
  const errors: string[] = []
  context.on('weberror', (e) => errors.push(e.error().message))
  const page = await context.newPage()
  await page.clock.install()
  const frame = page.locator('.preview iframe')
  const app = page.frameLocator('.preview iframe').frameLocator('iframe')
  const refresh = page.getByRole('button', { name: 'Refresh' })
  const status = (text: string) =>
    page.getByRole('status').filter({ hasText: text }).waitFor()
  const events = () => page.evaluate(() => window.example.events)
  async function ready(title: string) {
    await app.getByRole('heading', { name: title, exact: true }).waitFor()
    await status('ready')
    assert.equal(await frame.count(), 1)
    assert.equal(
      await frame.getAttribute('sandbox'),
      'allow-scripts allow-same-origin allow-forms',
    )
    assert.equal(await frame.getAttribute('title'), 'Embedded review')
    assert.equal(
      await page.locator('.preview').getAttribute('aria-busy'),
      'false',
    )
    const origin = new URL((await frame.getAttribute('src'))!).origin
    await assertDisplays(context, [origin])
    return origin
  }
  async function stall() {
    await page.evaluate(() => (window.example.mode = 'stall'))
    await refresh.click()
    await status('loading')
    assert.equal(
      await page.locator('.preview').getAttribute('aria-busy'),
      'true',
    )
    await page.waitForFunction(() => window.example.pending === 1)
  }
  async function release(count: number) {
    assert.equal(await page.evaluate(() => window.example.cancelled), count)
    const before = await events()
    await page.evaluate(() => window.example.resume())
    await page.waitForFunction(() => window.example.pending === 0)
    assert.deepEqual(await events(), before)
  }
  await page.goto(lab.origin)
  const first = await ready('notes 1')
  const origins = await page.evaluate(() => window.example.origins)
  assert.equal(origins.length, 2, 'StrictMode must allocate two displays')
  assert.notEqual(origins[0], origins[1])
  assert.equal(origins[1], first)
  assert.deepEqual(await events(), ['initial loading', 'initial ready'])
  await page.evaluate(() => {
    window.example.tag = 'latest'
    window.example.render()
  })
  await page.getByText('latest', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.example.origins), origins)
  await stall()
  await page.evaluate(() => (window.example.mode = 'normal'))
  await refresh.click()
  assert.equal(await ready('notes 3'), first)
  assert.deepEqual((await events()).slice(-3), [
    'initial ready',
    'latest loading',
    'latest ready',
  ])
  await release(1)
  await stall()
  await page.evaluate(() => {
    window.example.mode = 'normal'
    window.example.service = 'reports'
    window.example.render()
  })
  const second = await ready('reports 5')
  assert.notEqual(first, second)
  await release(2)
  assert.equal(
    await page.evaluate(() => window.example.calls.at(-1)),
    'reports http://localhost/examples',
  )
  await page.evaluate(() => (window.example.mode = 'failure'))
  await refresh.click()
  await status('could not be displayed')
  await assertDisplays(context, [])
  assert.equal((await events()).at(-1), 'latest error')
  await page.evaluate(() => (window.example.mode = 'normal'))
  await page.getByRole('button', { name: 'Retry' }).click()
  const retry = await ready('reports 7')
  assert.notEqual(retry, second)
  await stall()
  await page.evaluate(() => {
    window.example.owner.abort()
    if (document.querySelector('iframe'))
      throw Error('Owner abort retained display')
  })
  await status('closed')
  await release(3)
  await assertDisplays(context, [])
  await page.evaluate(() => {
    if (window.example.guest.signal.aborted)
      throw Error('View aborted its provider')
    window.example.owner = new AbortController()
    window.example.mode = 'normal'
    window.example.render()
  })
  const reopened = await ready('reports 9')
  assert.notEqual(reopened, retry)
  await page.evaluate(() => window.example.guest.abort())
  await status('closed')
  await page.evaluate(() => {
    window.example.guest = new AbortController()
    window.example.render()
  })
  const next = await ready('reports 10')
  assert.notEqual(next, reopened)
  await page.evaluate(() => {
    window.example.reuse = true
    window.example.service = 'notes'
    window.example.render()
  })
  await status('fresh')
  assert.equal(await frame.count(), 0)
  await page.evaluate(() => (window.example.reuse = false))
  await page.getByRole('button', { name: 'Retry' }).click()
  await ready('notes 11')
  await stall()
  await page.clock.fastForward(61000)
  await status('timed out')
  await assertDisplays(context, [])
  assert.deepEqual((await events()).slice(-2), [
    'latest loading',
    'latest error',
  ])
  await release(4)
  await page.evaluate(() => (window.example.mode = 'normal'))
  await page.getByRole('button', { name: 'Retry' }).click()
  const resumed = await ready('notes 13')
  // A working shell that goes away is distinct from a failed load.
  await frame.evaluate((node: HTMLIFrameElement) => {
    node.src += 'entry.js'
  })
  await status('closed')
  assert.equal((await events()).at(-1), 'latest closed')
  await assertDisplays(context, [])
  await refresh.click()
  assert.notEqual(await ready('notes 14'), resumed)
  await stall()
  const history = await events()
  await page.evaluate(() => window.example.render(false))
  await frame.waitFor({ state: 'detached' })
  await assertDisplays(context, [])
  await release(5)
  assert.deepEqual(await events(), history)
  const previous = await page.evaluate(() => {
    window.example.owner.abort()
    window.example.render()
    return window.example.origins.length
  })
  await status('closed')
  assert.equal(
    await page.evaluate(() => window.example.origins.length),
    previous,
  )
  assert.equal(await frame.count(), 0)
  assert.deepEqual((await events()).slice(history.length), ['latest closed'])

  // The host can run out of origins before mountPreview creates a display.
  // Its owner must still be able to cancel the Retry state.
  await page.evaluate(() => window.example.render(false))
  await page.locator('.preview').waitFor({ state: 'detached' })
  const start = (await events()).length
  await page.evaluate(() => {
    const state = window.example
    state.tag = 'editor'
    state.mode = 'no-origin'
    state.owner = new AbortController()
    state.render()
  })
  await status('Out of display slots')
  const retryButton = page.getByRole('button', { name: 'Retry' })
  assert.equal(await retryButton.isEnabled(), true)
  assert.deepEqual((await events()).slice(start), ['editor error'])
  await retryButton.click()
  await page.waitForFunction(
    (before) => window.example.events.length > before + 1,
    start,
  )
  await page.evaluate(() => window.example.owner.abort())
  await status('closed')
  assert.equal(await refresh.isDisabled(), true)
  assert.deepEqual((await events()).slice(start), [
    'editor error',
    'editor error',
    'editor closed',
  ])

  // A failure after mount removes the frame, but the environment can
  // still end that generation before the editor tries another origin.
  await page.evaluate(() => {
    const state = window.example
    state.mode = 'failure'
    state.owner = new AbortController()
    state.render()
  })
  await status('could not be displayed')
  await assertDisplays(context, [])
  await page.evaluate(() => window.example.guest.abort())
  await status('closed')
  assert.equal(await refresh.isDisabled(), true)
  assert.deepEqual((await events()).slice(-3), [
    'editor loading',
    'editor error',
    'editor closed',
  ])
  const nextCall = await page.evaluate(() => {
    const state = window.example
    state.guest = new AbortController()
    state.mode = 'normal'
    state.render()
    return state.calls.length + 1
  })
  await ready('notes ' + nextCall)
  assert.equal(await refresh.isEnabled(), true)

  // Retire both live signals. Aborting either later must not notify a new
  // owner or tear down its replacement. Check unmount after a failure too.
  const retire = await page.evaluateHandle(() => {
    const state = window.example
    const { guest, owner } = state
    state.guest = new AbortController()
    state.owner = new AbortController()
    state.tag = 'replacement'
    state.render()
    return () => {
      guest.abort()
      owner.abort()
    }
  })
  await ready('notes ' + (nextCall + 1))
  const live = await events()
  await retire.evaluate((cancel) => cancel())
  await retire.dispose()
  await ready('notes ' + (nextCall + 1))
  assert.deepEqual(await events(), live)
  await page.evaluate(() => (window.example.mode = 'failure'))
  await refresh.click()
  await status('could not be displayed')
  const final = await events()
  await page.evaluate(() => window.example.render(false))
  await page.locator('.preview').waitFor({ state: 'detached' })
  await page.evaluate(() => {
    window.example.owner.abort()
    window.example.guest.abort()
  })
  assert.deepEqual(await events(), final)
  await assertDisplays(context, [])
  assert.deepEqual(errors, [])
  console.log(
    'Packed React display verified under StrictMode, callback updates, reload, swap, timeout, closure, retry, abort and unmount',
  )
} finally {
  await browser?.close()
  await lab?.close()
  rmSync(root, { recursive: true, force: true })
}
