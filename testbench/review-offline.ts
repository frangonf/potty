// Take the generated kit out of its build tree. Node only has permission
// to read this copy, and no package manager or module resolution fallback.
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { hash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import {
  closeSync,
  cpSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { request } from 'node:http'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { writeNotes } from '../examples/branch/build.mjs'
import { writeVite } from '../packaging/review-vite.mjs'
import { packReview } from '../packaging/review.mjs'
import { assertDisplays } from './preview-cleanup-state.ts'
import { outputDirectory } from './fixture.mjs'

outputDirectory()
const root = mkdtempSync(join(realpathSync('.potty-dev'), 'review-offline-'))
const release = join(root, 'build')
const kit = join(root, 'copy')
const start = join(kit, 'start.mjs')
const manifest = join(kit, 'manifest.json')
const data = join(kit, 'assets.bin')
const env = {
  HOME: root,
  TMPDIR: root,
  PATH: process.env.PATH,
  LANG: 'C.UTF-8',
}
const launch = { cwd: root, env: { ...env, PATH: root } }
const permissions = ['--permission', '--allow-fs-read=' + kit]
const extra = process.argv.slice(2)
assert(extra.every((name) => ['--vite', '--fastapi'].includes(name)))
function toggle(at: number) {
  const fd = openSync(data, 'r+')
  try {
    const byte = Buffer.alloc(1)
    assert.equal(readSync(fd, byte, 0, 1, at), 1)
    byte[0] = byte[0]! ^ 1
    assert.equal(writeSync(fd, byte, 0, 1, at), 1)
  } finally {
    closeSync(fd)
  }
}
function verify(expected: boolean, ...args: string[]) {
  const status = spawnSync(
    process.execPath,
    [...permissions, start, '--verify', ...args],
    { ...launch, encoding: 'utf8', timeout: 15000 },
  )
  assert.equal(status.status, expected ? 0 : 1, status.stderr)
  assert.doesNotMatch(
    status.stderr + status.stdout,
    /PRIVATE-SENTINEL|Open http:/,
  )
}

async function probe(port: string) {
  const host = '127.0.0.1:' + port
  const display = randomUUID() + '.localhost:' + port
  async function get(
    path: string,
    headers: Record<string, string> = {},
    method = 'GET',
  ) {
    const req = request({
      host: '127.0.0.1',
      port,
      path,
      method,
      agent: false,
      headers: { host, ...headers },
      signal: AbortSignal.timeout(6000),
    })
    const received = once(req, 'response')
    req.end()
    const [res] = await received
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.equal(res.headers['x-content-type-options'], 'nosniff')
    assert.equal(res.headers['access-control-allow-origin'], undefined)
    assert.equal(res.headers['set-cookie'], undefined)
    const chunks: Buffer[] = []
    for await (const part of res) chunks.push(part)
    const body = Buffer.concat(chunks)
    assert.equal(body.includes('PRIVATE-SENTINEL'), false)
    return { status: res.statusCode, headers: res.headers, body }
  }
  const main = await get('/')
  assert.equal(main.status, 200)
  assert.match(main.headers['content-security-policy'], /connect-src 'self'$/)
  const config = JSON.parse((await get('/config.json')).body.toString())
  assert.equal(config.origin, 'http://' + host)
  assert.equal(config.preview, 'http://{slot}.localhost:' + port)
  assert.equal(config.local, false)
  assert.equal(config.gateway, false)
  assert.equal(config.fileOnly, true)
  for (const key of ['relay', 'examples', 'review', 'base'])
    assert(!Object.hasOwn(config, key))
  for (const name of ['node', ...extra.map((flag) => flag.slice(2))]) {
    const disk = config[name]
    const [size, expected] = disk.ranges[0]
    const verified = await get(disk.url, { range: 'bytes=0-' + (size - 1) })
    assert.equal(verified.status, 206)
    assert.equal(
      verified.headers['content-range'],
      'bytes 0-' + (size - 1) + '/' + disk.bytes,
    )
    assert.equal(hash('sha256', verified.body), expected)
    assert.equal(
      (await get(disk.url, { range: 'bytes=0-9223372036854775807' })).status,
      416,
    )
    assert.equal((await get(disk.url, { range: 'bytes=0-1,2-3' })).status, 416)
  }
  const catalog = JSON.parse(readFileSync(manifest, 'utf8'))
  const permitted = new Set<string>()
  for (const { name, sha256 } of catalog.files)
    if (name.endsWith('.wasm')) permitted.add('/.potty/modules/' + sha256)
  for (const name of catalog.images)
    for (const [, digest] of config[name].ranges)
      permitted.add('/.potty/blocks/' + digest)
  const disk = catalog.files.find(
    (record: { name: string }) => record.name === 'host' + config.node.url,
  )
  toggle(disk.offset)
  const changed = await get(config.node.url, {
    range: 'bytes=0-' + (config.node.ranges[0][0] - 1),
  })
  assert.equal(changed.status, 500)
  assert.equal(changed.body.length, 0)
  toggle(disk.offset)
  for (const path of [
    '/start.mjs',
    '/manifest.json',
    '/assets.bin',
    '/.env',
    '/../main.js',
    '/%2e%2e/main.js',
    '//main.js',
    '/main.js?view=1',
    '/potty-sw.js',
    '/reviews/' + 'a'.repeat(64) + '.json',
    '/review-gateway/list',
  ])
    assert((await get(path)).status >= 400, path)
  for (const headers of [
    { host: 'localhost:' + port },
    { host: 'example.invalid:' + port },
    { host: display + ':' + port },
    { host: 'a'.repeat(36) + '.localhost:' + port },
    { authorization: 'Bearer synthetic' },
    { cookie: 'blocked=1' },
    { origin: 'https://example.invalid' },
    { 'sec-fetch-site': 'cross-site' },
    { 'service-worker': 'script' },
  ] as Record<string, string>[])
    assert((await get('/main.js', headers)).status >= 400)
  assert((await get('/', {}, 'POST')).status >= 400)
  assert.equal((await get('/main.js', {}, 'HEAD')).body.length, 0)
  assert((await get('/?review=' + 'a'.repeat(64))).status >= 400)
  assert((await get('/main.js', { upgrade: 'websocket' })).status >= 400)
  const shell = await get('/__potty/', { host: display })
  assert.equal(shell.status, 200)
  assert(
    shell.headers['content-security-policy'].endsWith(
      'frame-ancestors http://' + host,
    ),
  )
  assert.equal(
    (await get('/potty-sw.js', { host: display, 'service-worker': 'script' }))
      .status,
    200,
  )
  for (const path of [
    '/',
    '/config.json',
    '/main.js',
    '/potty/worker.mjs',
    '/__potty/entry.js?x',
  ])
    assert((await get(path, { host: display })).status >= 400)
  // The application can set cookies on its own display.
  for (const path of ['/__potty/', '/__potty/entry.js', '/potty-sw.js'])
    assert.equal(
      (await get(path, { host: display, cookie: 'theme=dark' })).status,
      200,
    )
  assert(
    (
      await get('/__potty/shell.js', {
        host: display,
        'service-worker': 'script',
      })
    ).status >= 400,
  )
  return permitted
}

async function exercise(origin: string, permitted: Set<string>) {
  const bytes = packReview(await writeNotes(join(root, 'fixture')))
  const browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env,
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  })
  try {
    const context = await browser.newContext()
    const page = await context.newPage()
    page.setDefaultTimeout(45000)
    const errors: string[] = []
    context.on('weberror', () => errors.push('browser error'))
    await context.route('**/*', (route) => {
      const req = route.request()
      const url = new URL(req.url())
      if (
        (url.origin !== origin &&
          !(
            url.hostname.endsWith('.localhost') &&
            url.protocol === 'http:' &&
            url.port === new URL(origin).port
          )) ||
        req.method() !== 'GET' ||
        url.href.includes('private-file') ||
        url.pathname.startsWith('/reviews/')
      ) {
        errors.push('unexpected network request')
        return route.abort()
      }
      return route.continue()
    })
    await page.goto(origin)
    await page.getByRole('heading', { name: 'Open a review' }).waitFor()
    const fileOnly = async () => {
      assert.equal(await page.getByLabel('Review link or ID').count(), 0)
      assert.equal(
        await page.getByRole('button', { name: 'Inspect review' }).count(),
        0,
      )
      await page
        .getByRole('button', { name: 'Open file', exact: true })
        .waitFor()
    }
    await fileOnly()
    await page.getByLabel('Review file', { exact: true }).setInputFiles({
      name: 'private-file.potty',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(bytes),
    })
    await page.getByRole('heading', { name: 'private-file.potty' }).waitFor()
    assert.equal(page.workers().length, 0)
    const click = (name: string) =>
      page.getByRole('button', { name, exact: true }).click()
    await click('Start review')
    const view = page
      .getByTestId('primary')
      .frameLocator('iframe')
      .frameLocator('iframe')
    await view.getByText('Call Ana').waitFor({ timeout: 135000 })
    await click('Open another review')
    await fileOnly()
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Close', exact: true })
      .click()
    const first = await view.locator('body').evaluate(() => location.origin)
    await assertDisplays(context, [first])
    // A cookie set by the application must survive its next page load.
    const [popup] = await Promise.all([
      page.waitForEvent('popup'),
      click('Open in new tab'),
    ])
    const tab = popup.frameLocator('iframe')
    await tab.getByText('Call Ana').waitFor()
    assert.equal(
      await tab.locator('body').evaluate(() => {
        document.cookie = 'theme=dark; path=/'
        return document.cookie
      }),
      'theme=dark',
    )
    const reloaded = popup.waitForResponse(
      (r) => new URL(r.url()).pathname === '/__potty/entry.js',
    )
    await tab.locator('body').evaluate(() => {
      setTimeout(() => location.reload())
    })
    assert.equal((await reloaded).status(), 200)
    await tab.getByText('Call Ana').waitFor()
    await popup.close()
    await assertDisplays(context, [first])
    await view.getByLabel('Note').fill('Edited offline')
    await view.getByRole('button', { name: 'Add', exact: true }).click()
    await view.getByText('Edited offline', { exact: true }).waitFor()
    await click('Reset')
    await click('Reset environment')
    await view.getByText('Call Ana').waitFor()
    await view
      .getByText('Edited offline', { exact: true })
      .waitFor({ state: 'detached' })
    await view.getByText('Call Ana').waitFor()
    assert.equal(await view.locator('li').count(), 3)
    const restored = await view.locator('body').evaluate(() => location.origin)
    assert.notEqual(restored, first)
    await assertDisplays(context, [restored])
    await click('Stop')
    await click('Stop review')
    await page
      .getByRole('button', { name: 'Start review', exact: true })
      .waitFor()
    assert.equal(page.workers().length, 0)
    await assertDisplays(context, [])
    for (const flag of extra) {
      await click('Close file')
      await fileOnly()
      const vite = flag === '--vite'
      const folder = join(root, vite ? 'vite' : 'python')
      const file = packReview(
        vite ? await writeVite(folder) : await writeNotes(folder, true),
      )
      await page.getByLabel('Review file', { exact: true }).setInputFiles({
        name: 'private-file.potty',
        mimeType: 'application/octet-stream',
        buffer: Buffer.from(file),
      })
      if (vite) await click('Live edits')
      await click('Start review')
      await view.getByText('Call Ana').waitFor({ timeout: 135000 })
      if (vite) {
        const draft = view.getByLabel('Note')
        await draft.fill('Unsaved offline draft')
        await page.getByTestId('primary').locator('.shell textarea').focus()
        await page.keyboard.insertText(
          "sed -i 's/Field notes/Offline edits/' Card.jsx",
        )
        await page.keyboard.press('Enter')
        await view
          .getByRole('heading', { name: 'Offline edits', exact: true })
          .waitFor()
        assert.equal(await draft.inputValue(), 'Unsaved offline draft')
        console.log(
          'Verified local Vite HMR from a terminal edit with an unsaved draft.',
        )
      } else console.log('Verified local FastAPI and SQLite.')
      await click('Stop')
      await click('Stop review')
      await page
        .getByRole('button', { name: 'Start review', exact: true })
        .waitFor()
      assert.equal(page.workers().length, 0)
      await assertDisplays(context, [])
    }
    assert.deepEqual(await page.evaluate(() => caches.keys()), [
      'potty-runtime-v1',
    ])
    const keys = await page.evaluate(async () => {
      const store = await caches.open('potty-runtime-v1')
      return (await store.keys()).map((req) => new URL(req.url).pathname)
    })
    assert(keys.length > 0)
    for (const key of keys) assert(permitted.has(key))
    assert(!keys.some((key) => key.endsWith(hash('sha256', bytes))))
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}

try {
  const buildOptions = {
    env: {
      ...env,
      POTTY_BRANCH_BASE: process.env.POTTY_BRANCH_BASE,
      POTTY_VITE_BASE: process.env.POTTY_VITE_BASE,
      POTTY_FASTAPI_BASE: process.env.POTTY_FASTAPI_BASE,
    },
    encoding: 'utf8' as const,
    timeout: 180000,
  }
  const args = ['packaging/review-offline.mjs', '--out', release, ...extra]
  // Neither a caller-supplied site nor a linked image is an input.
  assert.equal(
    spawnSync(process.execPath, [...args, '--site', root], buildOptions).status,
    1,
  )
  const fake = join(root, 'fake')
  mkdirSync(fake)
  writeFileSync(join(root, 'fixture-only'), 'PRIVATE-SENTINEL')
  symlinkSync(join(root, 'fixture-only'), join(fake, 'base.erofs'))
  const refused = spawnSync(process.execPath, args, {
    ...buildOptions,
    env: { ...buildOptions.env, POTTY_BRANCH_BASE: fake },
  })
  assert.equal(refused.status, 1)
  assert.doesNotMatch(refused.stdout + refused.stderr, /PRIVATE-SENTINEL/)
  const result = JSON.parse(execFileSync(process.execPath, args, buildOptions))
  assert.equal(
    hash('sha256', readFileSync(join(release, 'start.mjs'))),
    result.launcherSha256,
  )
  assert.equal(spawnSync(process.execPath, args, buildOptions).status, 1)
  cpSync(release, kit, { recursive: true })
  rmSync(release, { recursive: true })
  verify(true)
  verify(false, '--site', root)
  const manifestBytes = readFileSync(manifest)
  writeFileSync(manifest, Buffer.concat([manifestBytes, Buffer.from(' ')]))
  verify(false)
  writeFileSync(manifest, manifestBytes)
  toggle(0)
  verify(false)
  toggle(0)
  const hidden = join(kit, '.env')
  writeFileSync(hidden, 'PRIVATE-SENTINEL')
  verify(false)
  unlinkSync(hidden)
  const external = join(root, 'external.bin')
  renameSync(data, external)
  symlinkSync(external, data)
  verify(false)
  unlinkSync(data)
  linkSync(external, data)
  verify(false)
  unlinkSync(external)
  verify(true)
  const child = spawn(
    process.execPath,
    [...permissions, '--allow-net', start],
    { ...launch, stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const finished = once(child, 'exit')
  try {
    const first = await Promise.race([
      once(child.stdout, 'data', { signal: AbortSignal.timeout(15000) }),
      finished,
    ])
    const match = /^Open (http:\/\/127[.]0[.]0[.]1:\d+)\//.exec(
      String(first[0]),
    )
    assert.ok(match)
    const origin = match[1]!
    const permitted = await probe(new URL(origin).port)
    await exercise(origin, permitted)
  } finally {
    child.kill('SIGTERM')
    const [code] = await finished
    assert.equal(code, 0)
  }
  console.log(
    'Verified portable release, loopback isolation, local SQLite editing, reset and disposal.',
  )
} finally {
  rmSync(root, { recursive: true, force: true })
}
