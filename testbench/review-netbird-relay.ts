// A real private review, separate origin and separate trusted WASM peer.
// The project, guest, review page and display have no overlay client.
import assert from 'node:assert/strict'
import { lstatSync, mkdtempSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium, type Browser } from 'playwright-core'
import { createReviewGateway } from '../services/review-gateway/server.ts'
import { provision } from './review-https.ts'
import { startRelay } from './review-netbird-relay-broker.ts'
import { outputDirectory } from './fixture.mjs'

outputDirectory()
assert(lstatSync('.potty-dev').isDirectory())
const home = mkdtempSync(resolve('.potty-dev', 'review-netbird-'))
let lab: Awaited<ReturnType<typeof provision>> | undefined
let broker: Awaited<ReturnType<typeof startRelay>> | undefined
let gateway: ReturnType<typeof createReviewGateway> | undefined
let browser: Browser | undefined
const audit: string[] = []
async function until(predicate: () => boolean, message: string) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return
    await sleep(50)
  }
  assert.fail(message)
}
try {
  const owner = await provision(home, { relay: true })
  lab = owner
  const peer = await startRelay(home)
  broker = peer
  assert(peer.client.allows('100.99.0.2'))
  assert(!peer.client.allows('100.99.0.1'))
  assert(!peer.client.allows('127.0.0.1'))
  const service = {
    id: 'mesh-sample',
    service: 'api',
    review: owner.review,
    users: ['reviewer-1'],
    target: { kind: 'netbird', address: '100.99.0.2', port: 8080 },
    allowWrites: false,
    path: '/payload',
    maxActive: 1,
    maxCalls: 5,
    maxUpload: 1,
    maxDownload: 4194304,
    timeoutMs: 30000,
    ttlSeconds: 60,
  }
  const access = createReviewGateway({
    policy: { version: 1, origin: owner.origin, services: [service] },
    proxyKey: owner.proxyKey,
    expires: (id) => (id === owner.review ? owner.expiresAt : 0),
    netbird: peer.client,
    audit: (event) => audit.push(event.kind),
  })
  gateway = access
  const flags = await owner.start(access.server)
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: flags,
  })
  const page = await browser.newPage({ viewport: { width: 1360, height: 840 } })
  page.setDefaultTimeout(45000)
  const errors: string[] = []
  page.on('pageerror', () => errors.push('Unexpected display error'))
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (
      ['https:', 'http:'].includes(url.protocol) &&
      url.origin !== owner.origin &&
      !/^https:\/\/[a-f0-9-]{36}\.potty-apps\.test$/.test(url.origin)
    )
      errors.push('Request outside the review and display')
    if (/netbird|target\.mjs|server\.wasm/.test(url.pathname))
      errors.push('Unexpected peer asset')
  })
  page.on('websocket', () => errors.push('Unexpected owner socket'))
  const click = (name: string) =>
    page.getByRole('button', { name, exact: true }).click()
  const view = page
    .getByTestId('primary')
    .frameLocator('iframe')
    .frameLocator('iframe')
  const local = () =>
    view.getByText('Local guest · linux arm64', { exact: true }).waitFor()
  await page.context().addCookies([owner.cookie])
  await page.goto(owner.origin + '/?review=' + owner.review)
  await page.getByText('Private artifact', { exact: true }).waitFor()
  await click('Start review')
  await local()
  async function approve(previous: number) {
    await click('Connect')
    await click('Approved services')
    const picker = page.getByLabel('Approved service')
    await picker.selectOption(service.id)
    assert.equal(await picker.locator('option').count(), 2)
    assert.equal(access.stats().grants, 0)
    assert.equal(access.stats().active, 0)
    assert.equal(peer.dials.length, previous)
    await click('Allow service')
  }
  assert.deepEqual(access.stats(), { grants: 0, active: 0, calls: 0 })
  await approve(0)
  await view.getByText('Verified 4194304 bytes', { exact: true }).waitFor()
  await until(
    () => access.stats().active === 0 && peer.closed === 1,
    'First mesh request stayed open',
  )
  await until(
    () => peer.relayBytes >= 4194304,
    'Relay traffic did not carry the full response',
  )
  assert.equal(access.stats().grants, 1)
  assert.equal(peer.dials.length, 1)
  const denied = await view.locator('main').evaluate(async () => {
    const check = async (path: string, method: string) => {
      try {
        const response = await fetch(path, {
          method,
          signal: AbortSignal.timeout(3000),
        })
        await response.body?.cancel()
        return !response.ok
      } catch (error) {
        if (error instanceof DOMException && error.name === 'TimeoutError')
          throw error
        return true
      }
    }
    return [await check('/other', 'GET'), await check('/payload', 'POST')]
  })
  assert.deepEqual(denied, [true, true])
  assert.equal(peer.dials.length, 1)
  await view.getByRole('button', { name: 'Read again' }).click()
  await until(
    () => peer.paused === 1,
    'The second response was not held in flight',
  )
  assert.equal(access.stats().active, 1)
  assert.equal(peer.dials.length, 2)
  await click('Connect')
  await page.getByRole('button', { name: /^Revoke Primary / }).click()
  await click('Close')
  await local()
  await until(
    () =>
      access.stats().active === 0 &&
      access.stats().grants === 0 &&
      peer.closed === 2,
    'Revocation left a grant, request or mesh socket open',
  )
  assert.equal(
    await view
      .locator('main')
      .evaluate(async () => (await fetch('/payload')).text()),
    'Local guest · linux arm64',
  )
  assert.equal(peer.dials.length, 2)
  // Repeat with the independent administrative cutoff while the page
  // remains open and the upstream peer stays connected.
  await approve(2)
  await until(
    () => peer.paused === 2,
    'The third response was not held in flight',
  )
  assert.equal(access.stats().active, 1)
  assert.equal(peer.dials.length, 3)
  access.revoke(owner.review, 'reviewer-1')
  assert.equal(access.stats().grants, 0)
  await until(
    () => access.stats().active === 0 && peer.closed === 3,
    'Administrative cutoff left a request or mesh socket open',
  )
  await local()
  await click('Connect')
  await click('Approved services')
  await page.getByText('No services are approved for this review.').waitFor()
  await click('Close')
  assert.deepEqual(
    audit.filter((event) => ['opened', 'closed'].includes(event)),
    ['opened', 'closed', 'opened', 'closed'],
  )
  const info = await peer.evidence()
  await click('Stop')
  await click('Stop review')
  await page
    .getByRole('button', { name: 'Start review', exact: true })
    .waitFor()
  assert.equal(page.workers().length, 0)
  assert.deepEqual(owner.leaks, [])
  assert.deepEqual(errors, [])
  console.log(
    JSON.stringify({
      ...info,
      revoked: ['reviewer', 'administrator'],
      guestRestored: true,
      active: access.stats().active,
      grants: access.stats().grants,
    }),
  )
} finally {
  gateway?.close()
  gateway?.server.closeAllConnections()
  lab?.close()
  try {
    await browser?.close()
  } finally {
    try {
      await broker?.close()
    } finally {
      rmSync(home, { force: true, recursive: true })
    }
  }
}
