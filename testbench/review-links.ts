// End-to-end authority checks against the actual static application.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { serveReview } from '../packaging/review-server.mjs'
import { startConnection } from '../apps/cli/src/connect.ts'
import { prepareReview } from '../services/reviews/store.ts'
import { assertDisplays } from './preview-cleanup-state.ts'
import { outputDirectory } from './fixture.mjs'

const config = JSON.parse(readFileSync('dist/review/host/config.json', 'utf8'))
assert(config.review && config.base && config.local)
const lab = await serveReview('dist/review')
const home = mkdtempSync(join(tmpdir(), 'potty-links-'))
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, LANG: 'C.UTF-8' },
  args: [
    '--no-proxy-server',
    '--host-resolver-rules=MAP *.localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
  ],
})
const reports = '.potty-dev/review'
outputDirectory()
mkdirSync(reports, { recursive: true })
const calls: string[] = []
const upstream = createServer((req, res) => {
  calls.push(req.method + ' ' + req.url)
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(
    JSON.stringify({
      notes: [{ id: 1, text: 'Private local fixture' }],
      server: 'Test-owned backend',
    }),
  )
})
const errors: string[] = []
const contexts: Page[] = []
async function open() {
  const page = await browser.newPage({ viewport: { width: 1360, height: 840 } })
  page.setDefaultTimeout(75000)
  contexts.push(page)
  page.on('pageerror', (err) => errors.push(err.message))
  if (process.env.POTTY_TRACE === '1')
    page.on('console', (message) =>
      console.log(message.type(), message.text().slice(0, 160)),
    )
  await page.goto(lab.origin)
  return page
}
const click = (p: Page, name: string) =>
  p.getByRole('button', { name, exact: true }).click()
const frontend = 'http://127.0.0.1:5173'
let guest: Awaited<ReturnType<typeof startConnection>> | undefined
let reverse: Awaited<ReturnType<typeof startConnection>> | undefined
try {
  upstream.listen(0, '127.0.0.1')
  await once(upstream, 'listening')
  const address = upstream.address()
  assert.ok(address && typeof address !== 'string')
  const p = await open()
  await click(p, 'Start review')
  const view = p
    .getByTestId('primary')
    .frameLocator('iframe')
    .frameLocator('iframe')
  await view.getByText('Call Ana').waitFor()
  const invitation = async (code: string) => {
    await click(p, 'Connect')
    await click(p, 'Local computer')
    await p.getByLabel('Pairing code').fill(code)
    await click(p, 'Check pairing')
    assert(!(await p.locator('body').innerText()).includes(code))
  }
  const revoke = async () => {
    await click(p, 'Connect')
    await p.getByRole('button', { name: /^Revoke Primary / }).click()
    await click(p, 'Close')
  }
  guest = await startConnection({
    origin: lab.origin,
    mode: 'connect',
    port: 0,
    clientOrigin: frontend,
    ttl: 300,
  })
  await invitation(guest.code)
  const endpoint = 'http://127.0.0.1:' + guest.port + '/api/notes'
  const headers = { origin: frontend, 'x-potty-key': guest.clientKey! }
  assert.equal((await fetch(endpoint, { headers })).ok, false)
  await click(p, 'Allow connection')
  await p.getByText('1 active connection', { exact: true }).waitFor()
  const first = await fetch(endpoint, {
    headers,
    method: 'POST',
    body: JSON.stringify({ text: 'From local frontend' }),
  })
  assert.equal(first.status, 200)
  await first.body?.cancel()
  await click(p, 'Refresh preview')
  await view.getByText('From local frontend').waitFor()
  await revoke()
  await guest.closed
  await assert.rejects(fetch(endpoint, { headers }))
  reverse = await startConnection({
    mode: 'share',
    origin: lab.origin,
    port: address.port,
    ttl: 300,
  })
  await invitation(reverse.code)
  assert.equal(calls.length, 0)
  await click(p, 'Allow connection')
  await view.getByText('Private local fixture').waitFor()
  await view.getByLabel('Note').fill('Should not be forwarded')
  await view.getByRole('button', { name: 'Add' }).click()
  await view.getByText('Writes disabled').waitFor()
  assert.deepEqual(calls, ['GET /api/notes'])
  await p.screenshot({ path: join(reports, 'connected.png') })
  await revoke()
  await view.getByText('From local frontend').waitFor()
  await reverse.closed

  await click(p, 'Compare base')
  const other = p
    .getByTestId('secondary')
    .frameLocator('iframe')
    .frameLocator('iframe')
  await other.getByText('Call Ana').waitFor()
  await p.getByTestId('primary').getByRole('button', { name: 'Focus' }).click()
  await click(p, 'Connect')
  await click(p, 'Another review')
  await click(p, 'Connect reviews')
  await view.getByText('From local frontend').waitFor({ state: 'hidden' })
  await view.getByText('Call Ana').waitFor()
  assert.equal(await view.locator('li').count(), 3)
  await revoke()
  await view.getByText('From local frontend').waitFor()
  await click(p, 'Close comparison')
  await click(p, 'Close second review')
  await p.getByTestId('secondary').waitFor({ state: 'detached' })

  // Two repositories can have the same PR number and even the same commit.
  // Use two independent directional grants and revoke the selected one.
  const path = 'dist/review/host/reviews/' + config.review
  const body = readFileSync(path + '.bin')
  const alt = prepareReview(body, {
    ...JSON.parse(readFileSync(path + '.json', 'utf8')),
    repository: 'alternate/field-notes',
  })
  await p.route('**/reviews/' + alt.id + '.*', (route) => {
    const url = route.request().url()
    if (url.endsWith('.json')) return route.fulfill({ json: alt.metadata })
    if (url.endsWith('.bin')) return route.fulfill({ body })
    return route.fulfill({ status: 404 })
  })
  await click(p, 'Open another review')
  await p.getByLabel('Review link or ID').fill(alt.id)
  await click(p, 'Inspect review')
  await click(p, 'Start second review')
  await other.getByText('Call Ana').waitFor()
  await p.getByTestId('primary').getByRole('button', { name: 'Focus' }).click()
  const connections = p.getByRole('dialog', { name: 'Connections' })
  const firstName = 'Primary · examples/field-notes #258'
  const otherName = 'Second · alternate/field-notes #258'
  const sessions = p.getByRole('navigation', { name: 'Review sessions' })
  async function permit(from: string, to: string) {
    await sessions.getByRole('button', { name: from }).click()
    await click(p, 'Connect')
    await click(p, 'Another review')
    const prompt = connections.locator('.grant-summary')
    await prompt.getByText(from).waitFor()
    await prompt.getByText(to).waitFor()
    assert.ok(!(await connections.getByRole('checkbox').isChecked()))
    await click(p, 'Connect reviews')
    await connections.waitFor({ state: 'hidden' })
  }
  await permit(firstName, otherName)
  await view.getByText('From local frontend').waitFor({ state: 'hidden' })
  await permit(otherName, firstName)
  await other.getByText('From local frontend').waitFor()
  await click(p, 'Connect')
  await connections
    .getByText(/1 request/)
    .first()
    .waitFor()
  const firstGrant = connections.getByRole('button', {
    name: 'Revoke ' + firstName,
  })
  const otherGrant = connections.getByRole('button', {
    name: 'Revoke ' + otherName,
  })
  await firstGrant.waitFor()
  await otherGrant.waitFor()
  await p.screenshot({ path: join(reports, 'approvals.png') })
  await firstGrant.click()
  await firstGrant.waitFor({ state: 'detached' })
  assert.equal(await otherGrant.count(), 1)
  await otherGrant.click()
  await click(p, 'Close')
  await other.getByText('From local frontend').waitFor({ state: 'hidden' })
  await other.getByText('Call Ana').waitFor()
  await sessions.getByRole('button', { name: firstName }).click()
  await view.getByText('From local frontend').waitFor()
  await click(p, 'Close comparison')
  await click(p, 'Close second review')
  await p.getByTestId('secondary').waitFor({ state: 'detached' })
  console.log(
    'Same-number cross-repository approvals, counters and independent revocation passed.',
  )

  if (config.relay) {
    const receiver = await open()
    await click(receiver, 'Join live preview')
    const offer = async (writes: boolean) => {
      const choice = receiver.getByLabel('Allow this app to send changes')
      assert.equal(await choice.isChecked(), false)
      await choice.check()
      await click(receiver, 'Create my ID')
      await click(p, 'Share')
      await click(p, 'Share live application')
      const consent = p.getByLabel('Allow POST, PUT, PATCH and DELETE')
      assert.equal(await consent.isChecked(), false)
      if (writes) await consent.check()
      await click(p, 'Create my ID')
      const mine = async (peer: Page) => {
        const field = peer.getByLabel('My peer ID')
        await field.waitFor()
        return field.inputValue()
      }
      const a = await mine(p),
        b = await mine(receiver)
      assert.match(a, /^[0-9a-f]{64}$/)
      assert.notEqual(a, b)
      await p.getByLabel('Verified peer ID').fill(b)
      await receiver.getByLabel('Verified peer ID').fill(a)
      await click(p, 'Allow peer')
      await click(receiver, 'Pair and open')
      await receiver
        .getByText(writes ? 'Writes allowed' : 'Reads only', { exact: true })
        .waitFor()
      return [a, b]
    }
    const before = await offer(false)
    const remote = receiver
      .frameLocator('.remote iframe')
      .frameLocator('iframe')
    await remote.getByText('From local frontend').waitFor()
    assert.equal(receiver.workers().length, 0)
    const generation = await remote.locator('body').evaluate(() => {
      document.body.dataset.marker = 'before-refresh'
      return location.origin
    })
    await click(receiver, 'Refresh preview')
    await receiver.locator('.remote-view[aria-busy="false"]').waitFor()
    await remote.getByText('From local frontend').waitFor()
    assert.equal(
      await remote.locator('body').evaluate(() => location.origin),
      generation,
    )
    assert.equal(await remote.locator('body').getAttribute('data-marker'), null)
    assert.equal(receiver.workers().length, 0)
    await receiver.screenshot({ path: join(reports, 'peer.png') })
    const status = await remote.getByText('From local frontend').evaluate(
      async () =>
        (
          await fetch('/api/notes', {
            method: 'POST',
            body: JSON.stringify({ text: 'denied' }),
          })
        ).status,
    )
    assert.equal(status, 403)
    await revoke()
    // Idle revocation must close even a static display before another request.
    await receiver.getByText(/Peer session ended/).waitFor({ timeout: 10000 })
    await receiver.locator('.remote').waitFor({ state: 'detached' })
    await assertDisplays(receiver.context(), [])
    assert.equal(await receiver.getByLabel('Verified peer ID').count(), 0)
    const after = await offer(true)
    assert(after.every((id) => !before.includes(id)))
    await remote.getByText('From local frontend').waitFor()
    await remote.getByLabel('Note').fill('From second reviewer')
    await remote.getByRole('button', { name: 'Add' }).click()
    await remote.getByText('From second reviewer').waitFor()
    assert.equal(receiver.workers().length, 0)
    await click(p, 'Refresh preview')
    await view.getByText('From second reviewer').waitFor()
    assert.equal(await view.getByText('denied', { exact: true }).count(), 0)
    await receiver.setViewportSize({ width: 320, height: 568 })
    await receiver.getByText('Writes allowed', { exact: true }).waitFor()
    assert.equal(
      await receiver.evaluate(() => document.documentElement.scrollWidth),
      320,
    )
    await receiver.screenshot({ path: join(reports, 'peer-mobile.png') })
    await click(receiver, 'Leave preview')
    await assertDisplays(receiver.context(), [])
    await p
      .getByText('1 active connection', { exact: true })
      .waitFor({ state: 'hidden', timeout: 10000 })
    await receiver.close()
    await view.getByText('From second reviewer').waitFor()
    console.log(
      'Both peers consented to a write. Approval loss closed the other view and revoked the pairing in both directions.',
    )
  }
  await click(p, 'Stop')
  await click(p, 'Stop review')
  await p.getByRole('button', { name: 'Start review' }).waitFor()
  assert.deepEqual(errors, [])
  console.log(
    'Product authorization passed. Local frontend, reverse read-only, second review' +
      (config.relay ? ', paired Iroh receiver' : '') +
      ' and revocation.',
  )
} catch (error) {
  for (const [index, page] of contexts.entries()) {
    if (page.isClosed()) continue
    await page
      .screenshot({ path: join(reports, 'link-error-' + index + '.png') })
      .catch(() => {})
    for (const frame of page.frames())
      console.log(
        (
          await frame
            .locator('body')
            .innerText({ timeout: 1500 })
            .catch(() => '')
        ).slice(0, 800),
      )
  }
  console.log(errors)
  throw error
} finally {
  guest?.close()
  reverse?.close()
  upstream.close()
  upstream.closeAllConnections()
  await browser.close()
  await lab.close()
  rmSync(home, { recursive: true, force: true })
}
