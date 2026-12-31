// The external app has one packed SDK, with no workspace packages or
// direct Unkernel dependencies. Only the test runner knows about Nix.
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  readFileSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { assertDisplays } from './preview-cleanup-state.ts'
import { buildSync } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import assert from 'node:assert/strict'
import { trustedImage } from '../packaging/review-images.mjs'
import { parseReview } from '../packages/protocol/src/review.ts'
import { hash } from 'node:crypto'
import { packReview } from '../packaging/review.mjs'
import { buildReviewWarm } from '../packaging/review-warm.mjs'
import { buildDiskPlan } from '../packaging/review-disk.mjs'
import { serveReview } from '../packaging/review-server.mjs'
import { publishReview } from '../services/reviews/store.ts'
import { writeNotes } from '../examples/branch/build.mjs'

const development = process.argv.includes('--development')
const prepared = process.argv.includes('--prepared')
const local = process.argv.includes('--file')
const root = mkdtempSync(join(tmpdir(), 'potty-environment-'))
const host = join(root, 'host')
const env = {
  HOME: root,
  TMPDIR: root,
  PATH: process.env.PATH,
  LANG: 'C.UTF-8',
}
let lab: Awaited<ReturnType<typeof serveReview>> | undefined
let browser: Browser | undefined
try {
  execFileSync(
    'pnpm',
    ['--filter', '@potty/session', 'pack', '--pack-destination', root],
    { env: { ...env, npm_config_offline: 'true' } },
  )
  const pkg = join(root, 'node_modules/@potty/session')
  mkdirSync(pkg, { recursive: true })
  const archive = readdirSync(root).find((f) => f.endsWith('.tgz'))!
  execFileSync(
    'tar',
    ['-xzf', join(root, archive), '--strip-components=1', '-C', pkg],
    { env },
  )
  mkdirSync(host)
  writeFileSync(
    join(host, 'index.html'),
    '<!doctype html><meta charset=utf-8><title>Standalone consumer</title><nav></nav><output></output><main></main><script type=module src=/main.js></script>',
  )
  writeFileSync(join(root, 'package.json'), '{"type":"module","private":true}')
  copyFileSync('examples/sdk-environment/main.ts', join(root, 'main.ts'))
  if (development) {
    // A trusted editor panel loads the SDK in its own document while
    // borrowing its opener's environment. Its WebSocket port is created
    // in the panel realm, then transferred to the original guest worker.
    writeFileSync(
      join(root, 'main.ts'),
      readFileSync(join(root, 'main.ts'), 'utf8') +
        `
        button('Detach panel', () => {
          const app = current!
          const editor = window.open('/panel.html', '_blank')
          if (!editor) throw Error('Panel blocked')
          const accept = (event: MessageEvent) => {
            if (event.source !== editor || event.origin !== location.origin ||
                event.data !== 'editor-ready') return
            window.removeEventListener('message', accept)
            editor.mountEditor(view(app))
          }
          window.addEventListener('message', accept, {signal: app.signal})
        })
        `,
    )
    writeFileSync(
      join(host, 'panel.html'),
      '<!doctype html><meta charset=utf-8><title>Panel</title><main></main><script type=module src=/panel.js></script>',
    )
    writeFileSync(
      join(root, 'panel.ts'),
      `
      import { mountPreview, type PreviewOptions } from '@potty/session/preview'
      import type { Environment } from '@potty/session/environment'
      declare global {
        interface Window {
          mountEditor(options: PreviewOptions & {environment: Environment}): void
          writeTitle(): Promise<void>
        }
      }
      window.mountEditor = (options) => {
        const panel = mountPreview(document.querySelector('main')!, options)
        window.writeTitle = async () => {
          const app = options.environment
          const file = (await app.files()).find(({path}) => path === 'Card.jsx')!
          if (file.bytes instanceof Uint8Array) throw Error('Expected opener bytes')
          const changed = new TextDecoder().decode(file.bytes).replace('From shell', 'From editor')
          await app.write(file.path, new TextEncoder().encode(changed))
        }
        void panel.closed.then(() => window.close())
      }
      window.opener.postMessage('editor-ready', location.origin)
      `,
    )
  }
  const entries = development ? ['main.ts', 'panel.ts'] : ['main.ts']
  execFileSync(
    resolve('node_modules/.bin/tsc'),
    [
      '--ignoreConfig',
      '--strict',
      '--target',
      'es2024',
      '--module',
      'nodenext',
      '--noEmit',
      ...entries,
    ],
    { cwd: root, env, stdio: 'inherit' },
  )
  buildSync({
    absWorkingDir: root,
    entryPoints: entries,
    outdir: 'host',
    format: 'esm',
    bundle: true,
  })
  writeFileSync(
    join(root, 'install.mjs'),
    "import {copyGuestAssets,copyPreviewAssets} from '@potty/session/assets'; await copyGuestAssets('host/potty'); await copyPreviewAssets('preview',{hostOrigin:'https://owner.invalid'})",
  )
  execFileSync(process.execPath, ['install.mjs'], { cwd: root, env })
  const bytes = packReview(
    development
      ? 'dist/review-vite-app'
      : await writeNotes(join(root, 'input')),
  )
  const { id } = publishReview(join(host, 'reviews'), bytes, {
    repository: 'test/project',
    pr: 7,
    sha: 'a'.repeat(40),
    visibility: 'public',
    expiresAt: Date.now() + 600000,
  })
  const { source, image, profile } = trustedImage(development ? 'vite' : 'node')
  const node = buildDiskPlan(image, '/runtime.erofs', profile.ranges)
  const prime = process.argv.includes('--pack')
  let packs = 0
  if (prime) {
    const result = buildReviewWarm(image, node, '/startup.pack')
    assert.ok(result)
    writeFileSync(join(host, 'startup.pack'), result.bytes)
    Object.assign(node, { template: result.template })
  }
  copyFileSync(source, join(host, 'runtime.erofs'))
  writeFileSync(
    join(host, 'config.json'),
    JSON.stringify({
      review: id,
      mode: development ? 'development' : 'review',
      preview: 'https://{slot}.preview.invalid',
      node,
    }),
  )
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
  context.setDefaultTimeout(development ? 100000 : 45000)
  const page = await context.newPage()
  context.on('response', (res) => {
    if (new URL(res.url()).pathname === '/startup.pack' && res.ok()) packs++
  })
  const errors: string[] = []
  context.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)))
  page.on('pageerror', (e) => errors.push(e.message))
  if (process.env.POTTY_TRACE === '1') {
    page.on('pageerror', (e) =>
      console.log('error from page', e.message, e.stack),
    )
    context.on('console', (message) =>
      console.log(message.type(), message.text().slice(0, 200)),
    )
    context.on('response', (res) => {
      if (res.status() >= 500) console.log(res.status(), res.url())
    })
    context.on('requestfailed', (request) =>
      console.log('failed', request.url(), request.failure()?.errorText),
    )
  }
  const action = (name: string) =>
    page.getByRole('button', { name, exact: true }).click()
  await page.goto(lab.origin)
  assert.equal(page.workers().length, 0)
  await page.evaluate(() => localStorage.setItem('test', 'workspace'))
  let reviewReads = 0
  page.on('request', (req) => {
    if (new URL(req.url()).pathname.startsWith('/reviews/')) reviewReads++
  })
  if (prepared) {
    const button = development ? 'Prepare Vite' : 'Prepare Node'
    assert.equal(await page.getByRole('button', { name: button }).count(), 1)
    await action(button)
    await page
      .locator('output')
      .filter({ hasText: 'Interpreter ready' })
      .waitFor()
    assert.equal(page.workers().length, 1)
    assert.equal(reviewReads, 0)
    assert.equal(await page.locator('iframe').count(), 0)
  }
  const warm = page.workers()[0]
  if (local) {
    await page.getByLabel('Local review file').setInputFiles({
      name: 'review.potty',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(bytes),
    })
    assert.equal(page.workers().length, prepared ? 1 : 0)
  }
  const start = performance.now()
  await action('Run')
  const app = page.frameLocator('main iframe').frameLocator('iframe')
  await app.getByText('Call Ana').waitFor()
  assert.equal(page.workers().length, 1)
  if (prepared) {
    assert.equal(
      page.workers()[0],
      warm,
      'Expected to reuse exactly the prepared worker',
    )
    console.log(
      'Prepared SDK run including artifact read and visible SQLite data',
      Math.round(performance.now() - start),
      'ms',
    )
  }
  if (development) {
    const [window] = await Promise.all([
      page.waitForEvent('popup'),
      action('Detach panel'),
    ])
    const editor = window.frameLocator('main iframe').frameLocator('iframe')
    await editor.getByText('Call Ana').waitFor({ timeout: 12000 })
    assert.equal(window.workers().length, 0)
    await editor.getByLabel('Note').fill('Editor draft')
    await app.getByLabel('Note').fill('Untouched')
    for (const [command, heading] of [
      ['Edit title', 'In place'],
      ['Shell edit', 'From shell'],
    ] as const) {
      const start = performance.now()
      await action(command)
      await app
        .getByRole('heading', { name: heading, exact: true })
        .waitFor({ timeout: 20000 })
      await editor
        .getByRole('heading', { name: heading, exact: true })
        .waitFor({ timeout: 5000 })
      assert.equal(await editor.getByLabel('Note').inputValue(), 'Editor draft')
      assert.equal(await app.getByLabel('Note').inputValue(), 'Untouched')
      console.log(
        command +
          ' to visible HMR: ' +
          Math.round(performance.now() - start) +
          'ms',
      )
    }
    await window.evaluate(() =>
      (globalThis as unknown as { writeTitle(): Promise<void> }).writeTitle(),
    )
    for (const [pane, draft] of [
      [app, 'Untouched'],
      [editor, 'Editor draft'],
    ] as const) {
      await pane
        .getByRole('heading', { name: 'From editor', exact: true })
        .waitFor({ timeout: 15000 })
      assert.equal(await pane.getByLabel('Note').inputValue(), draft)
    }
    await window.close()
    assert.equal(page.workers().length, 1)
  }
  await app.getByLabel('Note').fill('From the embed')
  await app.getByRole('button', { name: 'Add' }).click()
  await app.getByText('From the embed').waitFor()
  if (development) {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      action('Download edited title'),
    ])
    const output = readFileSync(await download.path())
    assert.equal(
      download.suggestedFilename(),
      hash('sha256', output) + '.potty',
    )
    const original = parseReview(bytes)
    const result = parseReview(output)
    assert.deepEqual(result.manifest, original.manifest)
    const wanted = original.files.find((x) => x.path === 'server/Card.jsx')!
    wanted.bytes = Buffer.from(
      new TextDecoder()
        .decode(wanted.bytes)
        .replace('Field notes', 'From editor'),
    )
    assert.deepEqual(
      result.files,
      original.files.map((f) => ({ ...f, bytes: Buffer.from(f.bytes) })),
    )
    assert.equal(output.includes('From the embed'), false)
  }
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    action('Open tab'),
  ])
  const separate = popup.frameLocator('iframe')
  await separate.getByText('From the embed').waitFor()
  const frame = page
    .frames()
    .find((frame) => frame.parentFrame()?.parentFrame())
  assert.ok(frame)
  assert.notEqual(new URL(frame.url()).origin, new URL(popup.url()).origin)
  const activeDisplays = [
    new URL(frame.url()).origin,
    new URL(popup.url()).origin,
  ]
  await assertDisplays(context, activeDisplays)
  // Removing the inner frame attribute must not weaken the response policy.
  await frame.evaluate(() => window.frameElement?.removeAttribute('sandbox'))
  const security = await frame.evaluate(
    async (host) => ({
      popup: window.open('about:blank', '_blank') !== null,
      same: localStorage.getItem('test'),
      read: await fetch(host + '/config.json').then(
        () => true,
        () => false,
      ),
      replace: await navigator.serviceWorker.register('/main.js').then(
        () => true,
        () => false,
      ),
      devices:
        (
          document as Document & {
            featurePolicy?: { allowsFeature(name: string): boolean }
          }
        ).featurePolicy?.allowsFeature('camera') ?? false,
    }),
    lab.origin,
  )
  assert.deepEqual(security, {
    popup: false,
    same: null,
    read: false,
    replace: false,
    devices: false,
  })
  const other = await context.newPage()
  await other.goto(frame.url())
  assert.equal(
    await other.evaluate(async () => {
      try {
        return (await fetch('/api/notes')).ok
      } catch {
        return false
      }
    }),
    false,
  )
  await other.close()
  await Promise.all([
    page.waitForEvent('framedetached', (detached) => detached === frame),
    action('Refresh'),
  ])
  await app.getByText('From the embed').waitFor()
  await assertDisplays(context, activeDisplays)
  await action('Reset')
  await app.getByText('Call Ana').waitFor()
  assert.equal(await app.locator('li').count(), 3)
  if (development)
    await app
      .getByRole('heading', { name: 'Field notes', exact: true })
      .waitFor()
  if (!popup.isClosed()) await popup.waitForEvent('close', { timeout: 3000 })
  assert(popup.isClosed())
  const replacement = await app.locator('main').evaluate(() => location.origin)
  assert.ok(!activeDisplays.includes(replacement))
  await assertDisplays(context, [replacement])
  await Promise.all([
    page.workers()[0]!.waitForEvent('close', { timeout: 10000 }),
    action('Stop'),
  ])
  await page.locator('output').filter({ hasText: 'disposed' }).waitFor()
  assert.equal(reviewReads, local ? 0 : 2)
  assert.equal(await page.locator('main iframe').count(), 0)
  assert.equal(page.workers().length, 0)
  await assertDisplays(context, [])
  assert.deepEqual(errors, [])
  assert.equal(packs, prime ? 1 : 0)
  console.log(
    'Packed SDK: isolated frame, tab, shared data, reset, revocation and disposal verified',
  )
} catch (error) {
  if (process.env.POTTY_TRACE === '1')
    for (const page of browser?.contexts()[0]?.pages() ?? [])
      for (const frame of page.frames())
        console.log(
          frame.url(),
          (
            await frame
              .locator('body')
              .innerText({ timeout: 1500 })
              .catch(() => '')
          ).slice(0, 500),
        )
  throw error
} finally {
  await browser?.close()
  await lab?.close()
  rmSync(root, { recursive: true, force: true })
}
