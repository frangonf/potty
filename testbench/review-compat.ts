// Three independent HTTP services in one offline browser Linux guest.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, type Browser } from 'playwright-core'
import { buildSync } from 'esbuild'
import { install } from '../apps/review/install.mjs'
import { packReview } from '../packaging/review.mjs'
import { buildDiskPlan } from '../packaging/review-disk.mjs'
import { serveReview } from '../packaging/review-server.mjs'
import { writeParcelBoard } from '../examples/review-compat/build.mjs'
import { outputDirectory } from './fixture.mjs'

function build(name: string) {
  return execFileSync('nix-build', ['--no-out-link', 'nix/' + name + '.nix'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim()
}
const base = process.env.POTTY_BRANCH_BASE || build('branch')
const compat = process.env.POTTY_REVIEW_COMPAT || build('review-compat')
outputDirectory()
assert(lstatSync('.potty-dev').isDirectory())
const work = mkdtempSync(resolve('.potty-dev', 'review-compat-'))
const previous = process.env.TMPDIR
let browser: Browser | undefined
let lab: Awaited<ReturnType<typeof serveReview>> | undefined
try {
  process.env.TMPDIR = work
  const host = join(work, 'host')
  mkdirSync(host)
  await install(work, 'https://owner.invalid')
  const bundle = packReview(writeParcelBoard(join(work, 'input'), compat))
  const sha256 = hash('sha256', bundle)
  writeFileSync(join(host, 'app.bin'), bundle)
  const original = join(base, 'base.erofs')
  const image = readFileSync(original)
  const profile = JSON.parse(
    readFileSync('packaging/branch-profile.json', 'utf8'),
  )
  assert.equal(
    hash('sha256', image),
    profile.sha256,
    'Use the pinned Node image',
  )
  const disk = buildDiskPlan(image, '/node.erofs', profile.ranges)
  copyFileSync(original, join(host, 'node.erofs'))
  writeFileSync(
    join(host, 'config.json'),
    JSON.stringify({
      preview: 'https://{slot}.preview.invalid',
      sha256,
      disk,
    }),
  )
  writeFileSync(
    join(host, 'index.html'),
    '<!doctype html><meta charset=utf-8><title>Parcel board</title><nav></nav><output></output><main></main><script type=module src="/lab.js"></script>',
  )
  buildSync({
    entryPoints: ['examples/review-compat/lab.ts'],
    outfile: join(host, 'lab.js'),
    bundle: true,
    format: 'esm',
    alias: {
      '@potty/session/environment': resolve(
        'packages/session/dist/environment.mjs',
      ),
      '@potty/session/preview': resolve('packages/session/dist/preview.mjs'),
    },
  })
  lab = await serveReview(work)
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: work, TMPDIR: work, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    ],
  })
  const page = await browser.newPage({ viewport: { width: 1280, height: 840 } })
  page.setDefaultTimeout(150000)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (
      ['http:', 'https:'].includes(url.protocol) &&
      url.origin !== lab!.origin &&
      !(
        url.protocol === 'http:' &&
        /^[a-f0-9-]{36}\.localhost$/.test(url.hostname) &&
        url.port === new URL(lab!.origin).port
      )
    )
      errors.push('Unexpected request outside the synthetic review')
  })
  if (process.env.POTTY_TRACE === '1')
    page.on('console', (message) =>
      console.error(message.type(), message.text().slice(-300)),
    )
  await page.goto(lab.origin)
  const command = (name: string) =>
    page.getByRole('button', { name, exact: true }).click()
  const state = page.locator('output')
  async function ready(action: string) {
    await command(action)
    await state.filter({ hasText: /ready|failed/ }).waitFor()
    assert.equal(await state.innerText(), 'ready')
  }
  await ready('Start')
  assert.equal(page.workers().length, 1)
  const app = page.frameLocator('main iframe').frameLocator('iframe')
  const main = app.locator('main')
  await app.getByRole('heading', { name: 'Parcel board' }).waitFor()
  const details = await main.evaluate(async () => {
    const result = await fetch('/static/status')
    const range = await fetch('/static/sample.txt', {
      headers: { Range: 'bytes=2-5' },
    })
    const head = await fetch('/static/sample.txt', { method: 'HEAD' })
    const absent = await fetch('/static/absent.txt')
    return {
      status: await result.json(),
      range: [
        range.status,
        range.headers.get('content-range'),
        await range.text(),
      ],
      head: [head.status, await head.text()],
      absent: absent.status,
    }
  })
  assert.equal(details.status.arch, 'arm64')
  assert.equal(details.status.platform, 'linux')
  assert.match(details.status.go, /^go1\./)
  assert.deepEqual(details.range, [206, 'bytes 2-5/10', '2345'])
  assert.deepEqual(details.head, [200, ''])
  assert.equal(details.absent, 404)
  const add = async () => {
    await app.getByLabel('Parcel').fill('Box 17')
    await app.getByRole('button', { name: 'Add' }).click()
    await app.getByText('Box 17', { exact: true }).waitFor()
  }
  await app.getByText('Crate 4', { exact: true }).waitFor()
  await add()
  const result = await main.evaluate(async () => {
    const res = await fetch('/parcels')
    const bad = await fetch('/parcels', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    return { body: await res.json(), bad: bad.status }
  })
  assert.deepEqual(result, { body: ['Crate 4', 'Box 17'], bad: 400 })
  // Event 2 cannot be generated until the real browser EventSource has
  // received event 1. This rules out a buffered reply masquerading as SSE.
  await app.getByRole('button', { name: 'Scan' }).click()
  await app
    .getByText('1 · Sorting', { exact: true })
    .waitFor({ timeout: 15000 })
  await app.getByRole('button', { name: 'Continue' }).click()
  await app
    .getByText('2 · Delivered', { exact: true })
    .waitFor({ timeout: 15000 })
  const cancelled = await main.evaluate(async () => {
    const first = await fetch('/events/chunks', {
      signal: AbortSignal.timeout(15000),
    })
    const reader = first.body!.getReader()
    const part = await reader.read()
    if (part.done) throw Error('Missing stream')
    const busy = await fetch('/events/sse')
    if (busy.status !== 409) throw Error('Scanner admitted concurrent work')
    await busy.text()
    await reader.cancel()
    const signal = AbortSignal.timeout(10000)
    for (;;) {
      const state = await (await fetch('/events/status', { signal })).json()
      if (!state.waiting) return state.cancelled
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  })
  assert.equal(cancelled, 1)
  const chunks = await main.evaluate(async () => {
    const signal = AbortSignal.timeout(20000)
    const reply = await fetch('/events/chunks', { signal })
    const reader = reply.body!.pipeThrough(new TextDecoderStream()).getReader()
    let text = ''
    while (!text.includes('\n')) {
      const part = await reader.read()
      if (part.done) throw Error('Missing first chunk')
      text += part.value
    }
    const first = text
    const release = await fetch('/events/continue', { method: 'POST', signal })
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      text += part.value
    }
    return { first, text, release: release.status }
  })
  assert.deepEqual(chunks, { first: 'one\n', text: 'one\ntwo\n', release: 204 })
  await ready('Restart Hono')
  await app.getByText('Box 17', { exact: true }).waitFor()
  const status = await main.evaluate(
    async () => await (await fetch('/events/status')).json(),
  )
  assert.deepEqual(status, { waiting: false, cancelled: 0 })
  await ready('Restart Express')
  await app.getByText('Crate 4', { exact: true }).waitFor()
  assert.equal(await app.locator('li').count(), 1)
  await add()
  await ready('Reset')
  await app.getByText('Crate 4', { exact: true }).waitFor()
  assert.equal(await app.locator('li').count(), 1)
  await Promise.all([page.workers()[0]!.waitForEvent('close'), command('Stop')])
  await state.filter({ hasText: 'disposed' }).waitFor()
  assert.equal(page.workers().length, 0)
  assert.equal(await page.locator('main iframe').count(), 0)
  assert.deepEqual(errors, [])
  console.log(
    JSON.stringify({
      chromium: browser.version(),
      image: profile.sha256,
      artifactBytes: bundle.length,
      sha256,
      guest: details.status,
      checks: [
        'go-static',
        'vue',
        'express-json',
        'hono-eventsource',
        'stream-cancel',
        'chunked-fetch',
        'restart',
        'reset',
        'dispose',
      ],
    }),
  )
} finally {
  await browser?.close()
  await lab?.close()
  if (previous === undefined) delete process.env.TMPDIR
  else process.env.TMPDIR = previous
  rmSync(work, { recursive: true, force: true })
}
