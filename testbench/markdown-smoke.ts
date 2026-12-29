import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { serveExample } from '../examples/markdown/serve.ts'
import { serveDemo } from '../packaging/demo.mjs'
import { parseBundle } from '../dist/runtime/packages/protocol/bundle.mjs'

const sample = await readFile(
  new URL('../examples/markdown/queue.md', import.meta.url),
  'utf8',
)
const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
  encoding: 'utf8',
}).trim()
const profile = await mkdtemp('/tmp/potty-markdown-')
let browser, workspace, reader
try {
  reader = await serveExample()
  const origin = reader.origin
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: {
      HOME: profile,
      TMPDIR: profile,
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
    },
    args: ['--no-proxy-server'],
  })
  const page = await browser.newPage()
  const errors: string[] = []
  const paths: string[] = []
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (url.origin !== origin || req.method() !== 'GET')
      errors.push('Unexpected request')
    paths.push(url.pathname)
  })
  let workers = 0
  page.on('worker', () => workers++)
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const status = (text: RegExp) =>
    page.getByRole('status').filter({ hasText: text }).waitFor()
  const link = page.getByRole('link', { name: 'Download sort bundle' })
  const load = (text: string) =>
    page.getByLabel('Open Markdown').setInputFiles({
      name: 'example.md',
      mimeType: 'text/markdown',
      buffer: Buffer.from(text),
    })
  assert.equal((await fetch(reader.origin + '/queue.md')).status, 404)
  assert.equal((await fetch(reader.origin, { method: 'POST' })).status, 404)
  const previewStart = performance.now()
  await page.goto(origin)
  await page.getByRole('heading', { name: 'Sort a job queue' }).waitFor()
  const previewMs = Math.round(performance.now() - previewStart)
  const trace = await page.evaluateHandle(() => {
    const calls: unknown[] = []
    const stopped = new Set<Worker>()
    Worker.prototype.terminate = new Proxy(Worker.prototype.terminate, {
      apply(target, worker, args) {
        stopped.add(worker)
        return Reflect.apply(target, worker, args)
      },
    })
    Worker.prototype.postMessage = new Proxy(Worker.prototype.postMessage, {
      apply(target, worker, args) {
        const { method, payload } = args[0]
        calls.push([
          method,
          payload.recipe,
          payload.files.map((file: { path: string; bytes: Uint8Array }) => [
            file.path,
            new TextDecoder().decode(file.bytes),
          ]),
        ])
        return Reflect.apply(target, worker, args)
      },
    })
    return () => ({ stopped: stopped.size, calls })
  })
  const changed = sample.replace('triage', 'different')
  for (const text of [
    sample.replace('potty-sort', 'sh'),
    changed,
    'x'.repeat(8193),
    sample + sample,
  ]) {
    await load(text)
    await status(/Unsupported|8 KiB/)
    assert.equal(await button('Run example').isEnabled(), false)
    assert.equal(await link.count(), 0)
  }
  await load(
    sample.replace(
      'Arrange three job names in byte order.',
      '<img src="unexpected"> [literal](https://example.invalid)',
    ),
  )
  await status(/Nothing has run/)
  assert.equal(await page.locator('img, a[href]').count(), 0)
  await button('Reset').click()
  assert.equal(workers, 0)
  assert.deepEqual(paths.toSorted(), ['/', '/markdown.css', '/viewer.mjs'])
  const started = performance.now()
  await button('Run example').click()
  await status(/Verified.*Exit 0/)
  const runMs = Math.round(performance.now() - started)
  const pending = page.waitForEvent('download')
  await link.click()
  const bytes = await readFile(await (await pending).path())
  const parsed = await parseBundle(bytes.toString())
  const input = 'triage\narchive\nbuild\n'
  assert.equal(parsed.recipe, 'sort')
  assert.equal(Buffer.from(parsed.files[0]!.bytes).toString(), input)
  assert.equal(
    parsed.outputSha256,
    createHash('sha256').update('archive\nbuild\ntriage\n').digest('hex'),
  )
  await load(changed)
  await status(/Unsupported/)
  assert.equal(await link.count(), 0)
  await button('Reset').click()
  await button('Run example').click()
  await status(/Verified.*Exit 0/)
  const call = ['recipe', 'sort', [['input.txt', input]]]
  assert.deepEqual(await trace.evaluate((read) => read()), {
    stopped: 2,
    calls: [call, call],
  })

  const custom = sample.replaceAll('triage', 'z-test')
  await load(custom)
  await status(/Nothing has run/)
  assert.equal(await link.count(), 0)
  assert.equal(workers, 2)
  await button('Run example').click()
  await status(/Verified.*Exit 0/)
  assert.equal(
    await page.locator('#output').textContent(),
    'archive\nbuild\nz-test\n',
  )
  await button('Reset').click()
  assert.equal(await link.count(), 0)

  const release = Promise.withResolvers<void>()
  await page.route(
    '**/potty/unkernel.wasm',
    async (route) => {
      await release.promise
      await route.abort()
    },
    { times: 1 },
  )
  try {
    const image = page.waitForRequest('**/potty/unkernel.wasm')
    await button('Run example').click()
    await image
    await button('Cancel').click()
    await status(/Cancelled/)
    assert.equal(await link.count(), 0)
  } finally {
    release.resolve()
  }

  await page.route(
    '**/potty/unkernel.wasm',
    (route) => route.fulfill({ body: 'bad image' }),
    { times: 1 },
  )
  await button('Run example').click()
  await status(/Outcome unknown/)
  assert.equal(await link.count(), 0)
  assert.equal(workers, 5)
  const customCall = [
    'recipe',
    'sort',
    [['input.txt', input.replace('triage', 'z-test')]],
  ]
  assert.deepEqual(await trace.evaluate((read) => read()), {
    stopped: 5,
    calls: [call, call, customCall, call, call],
  })
  assert(
    paths.every((path) =>
      [
        '/',
        '/viewer.mjs',
        '/markdown.css',
        '/potty/worker.mjs',
        '/potty/unkernel.wasm',
      ].includes(path),
    ),
  )

  // Compare only the fixed built-in example in a separate clean offline
  // workspace. Don't submit imported Markdown or touch the system clipboard.
  workspace = await serveDemo({ port: 0 } as Parameters<typeof serveDemo>[0])
  const manual = await browser.newPage()
  manual.on('pageerror', (error) => errors.push(error.message))
  const shellStart = performance.now()
  await manual.goto(workspace.origin)
  const screen = manual.locator('pre')
  await screen.filter({ hasText: 'potty$' }).waitFor({ state: 'attached' })
  const shellStartupMs = Math.round(performance.now() - shellStart)
  const copyStart = performance.now()
  await page
    .getByText('Copy steps for a browser guest', { exact: true })
    .click()
  const commands = (await page.locator('#commands').innerText()).split('\n')
  assert.deepEqual(commands, [
    "printf '%s\\n' 'triage' 'archive' 'build' > /work/input.txt",
    'LC_ALL=C /bin/busybox sort /work/input.txt',
  ])
  await manual.locator('textarea').focus()
  for (const command of commands) {
    await manual.keyboard.insertText(command)
    await manual.keyboard.press('Enter')
  }
  await screen
    .filter({ hasText: /archive\s+build\s+triage\s+potty\$/ })
    .waitFor({ state: 'attached' })
  await manual.keyboard.insertText('echo COPY-EXIT-$?')
  await manual.keyboard.press('Enter')
  await screen.filter({ hasText: 'COPY-EXIT-0' }).waitFor({ state: 'attached' })
  const copyMs = Math.round(performance.now() - copyStart)
  await manual.getByRole('button', { name: 'Bundles…' }).click()
  const dialog = manual.getByRole('dialog', { name: 'Execution bundles' })
  await dialog.getByLabel('Inspect bundle').setInputFiles({
    name: 'sort.json',
    mimeType: 'application/json',
    buffer: bytes,
  })
  await dialog.getByRole('button', { name: 'Run again' }).click()
  await dialog
    .getByRole('status')
    .filter({ hasText: /Matched · Exit 0/ })
    .waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Markdown reader verified fresh runs, reset, cancellation, invalid inputs and portable replay',
    {
      revision,
      chromium: browser.version(),
      previewMs,
      runMs,
      shellStartupMs,
      copyMs,
    },
  )
} finally {
  await browser?.close()
  workspace?.close()
  reader?.close()
  await rm(profile, { recursive: true, force: true })
}
