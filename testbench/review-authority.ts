// Product + real gateway with synthetic proxy authentication and destinations.
// Only the disposable lab and proxy talk on the host's loopback interface.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { provision } from './review-https.ts'
import { outputDirectory } from './fixture.mjs'
import { createReviewGateway } from '../services/review-gateway/server.ts'

const home = mkdtempSync(join(tmpdir(), 'review-authority-'))
const lab = await provision(home)
const policy = JSON.parse(
  readFileSync('examples/review-gateway/policy.json', 'utf8'),
)
const api = policy.services[0]
policy.origin = lab.origin
api.review = lab.review
const publicRoute = {
  kind: 'https',
  hostname: 'api.example.org',
  port: 443,
  address: '93.184.216.34',
}
policy.services.push({
  ...api,
  id: 'weather',
  service: 'egress',
  path: '/public',
  target: publicRoute,
})
const { expiresAt, proxyKey } = lab
const events: string[] = []
const calls: string[] = []
const privateCalls: string[] = []
const errors: string[] = []
const gateway = createReviewGateway({
  policy,
  proxyKey,
  expires: (id) => (id === lab.review ? expiresAt : 0),
  audit({ service, kind }) {
    events.push(service + ' ' + kind)
  },
  async https(dest, input) {
    assert.deepEqual(dest, publicRoute)
    assert.equal(input.method, 'GET')
    assert.deepEqual([...input.headers], [])
    calls.push(input.url)
    return new Response('approved-value', {
      headers: { 'content-type': 'text/plain', 'set-cookie': 'blocked=1' },
    })
  },
  netbird: {
    allows(ip) {
      return ip === api.target.address
    },
    async status() {
      return { management: true, synced: true }
    },
    onStatus() {
      return () => {}
    },
    async dial(dest) {
      assert.equal(dest.host, api.target.address)
      assert.equal(dest.port, api.target.port)
      const pending = Promise.withResolvers<Uint8Array | null>()
      const end = Promise.withResolvers<null>()
      let first = true
      return {
        async read() {
          if (!first) return end.promise
          first = false
          return pending.promise
        },
        async write(bytes) {
          privateCalls.push(new TextDecoder().decode(bytes))
          const body = JSON.stringify({
            server: 'Test mesh',
            notes: [{ id: 1, text: 'Approved mesh fixture' }],
          })
          pending.resolve(
            new TextEncoder().encode(
              'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ' +
                body.length +
                '\r\n\r\n' +
                body,
            ),
          )
        },
        async end() {
          end.resolve(null)
        },
        close() {
          pending.resolve(null)
          end.resolve(null)
        },
      }
    },
  },
})
const flags = await lab.start(gateway.server)
const reports = '.potty-dev/review'
outputDirectory()
mkdirSync(reports, { recursive: true })
const browser = await chromium.launch({
  executablePath: process.env.CHROME,
  env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, LANG: 'C.UTF-8' },
  args: flags,
})
const page = await browser.newPage({ viewport: { width: 1360, height: 840 } })
page.setDefaultTimeout(45000)
if (process.env.POTTY_TRACE === '1') {
  page.on('console', (m) => console.log(m.type(), m.text().slice(0, 200)))
  page.on('requestfailed', (r) =>
    console.log('request failed', new URL(r.url()).pathname, r.failure()),
  )
  page.on('response', (r) => {
    if (r.status() >= 300) console.log(r.status(), new URL(r.url()).pathname)
  })
}
page.on('pageerror', (err) => errors.push(err.message))
page.on('request', (req) => {
  const url = new URL(req.url())
  if (
    ['http:', 'https:'].includes(url.protocol) &&
    url.origin !== lab.origin &&
    !url.hostname.endsWith('.potty-apps.test')
  )
    errors.push(url.origin)
})
const click = (name: string) =>
  page.getByRole('button', { name, exact: true }).click()
const main = page.getByTestId('primary')
const view = main.frameLocator('iframe').frameLocator('iframe')
const original = () => view.getByText('Call Ana').waitFor({ timeout: 135000 })
async function settled(expected: number) {
  for (let i = 0; i < 100; i++) {
    if (gateway.stats().grants === expected && gateway.stats().active === 0)
      return
    await delay(50)
  }
  assert.equal(gateway.stats().grants, expected)
  assert.equal(gateway.stats().active, 0)
}
async function shell(text: string) {
  await main.locator('.shell textarea').focus()
  await page.keyboard.insertText(text)
  await page.keyboard.press('Enter')
}
async function approve() {
  await click('Connect')
  await click('Guest outbound')
  const select = page.getByLabel('Approved guest destination')
  await select.selectOption('weather')
  assert.deepEqual(await select.locator('option').allTextContents(), [
    'Select a destination',
    'weather.egress.invalid',
  ])
  await page
    .getByText('http://weather.egress.invalid/public', { exact: true })
    .waitFor()
  await settled(0)
  await click('Allow guest access')
  await page.getByText('1 active connection', { exact: true }).waitFor()
  await settled(1)
}
try {
  await page.goto(lab.origin)
  const route = '/reviews/' + lab.review + '.json'
  const response = () =>
    page.evaluate(async (path) => {
      const r = await fetch(path)
      return [r.status, r.headers.get('cache-control')]
    }, route)
  assert.deepEqual(await response(), [403, 'private, no-store'])
  await page.context().addCookies([lab.cookie])
  assert.deepEqual(await response(), [200, 'private, no-store'])
  await page.goto(lab.origin + '/?review=' + lab.review)
  await page.getByText('Private artifact', { exact: true }).waitFor()
  await page.locator('details.manifest summary').click()
  assert.equal(
    await page.getByRole('button', { name: 'Download original file' }).count(),
    0,
  )
  await page.locator('details.manifest summary').click()
  console.log(
    'Private review installed on a separate HTTPS site. Anonymous metadata was denied and authenticated delivery was no-store.',
  )
  const opt = page.getByLabel('Prepare restricted guest networking')
  assert.equal(await opt.isChecked(), false)
  await opt.check()
  await click('Start review')
  await original()
  await click('Changes')
  await page.getByText('Saved changes', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Save copy' }).count(), 0)
  await click('Terminal')
  assert.deepEqual(events, [])
  await click('Connect')
  await click('Approved services')
  const picker = page.getByLabel('Approved service')
  await picker.selectOption('staging-notes')
  assert.equal(await picker.locator('option').count(), 2)
  await settled(0)
  await click('Allow service')
  await view.getByText('Approved mesh fixture').waitFor()
  assert.match(privateCalls.join(''), /^GET \/api\/notes /)
  assert.doesNotMatch(privateCalls.join(''), /cookie:|authorization:|x-potty-/i)
  await click('Connect')
  await page.getByRole('button', { name: /^Revoke Primary / }).click()
  await click('Close')
  await original()
  await settled(0)
  console.log(
    'The compiled app used one private API through a synthetic NetBird peer and returned to local SQLite.',
  )
  await approve()
  const command = 'wget -qO- http://weather.egress.invalid/public/value'
  await shell(command + ' >limit.mjs')
  for (let i = 0; !calls.length && i < 200; i++) await delay(50)
  assert.deepEqual(calls, ['http://localhost/public/value'])
  await settled(1)
  await click('Files')
  const editor = main.getByRole('textbox', { name: 'File contents' })
  // The gateway settles before Linux writes the reply. Reload until then.
  async function saved(expected: string) {
    for (let i = 0; i < 60; i++) {
      await main
        .getByText('Working…', { exact: true })
        .waitFor({ state: 'hidden' })
      if ((await editor.inputValue()).trim() === expected) return
      await delay(250)
      await click('Reload file')
    }
    assert.equal((await editor.inputValue()).trim(), expected)
  }
  await saved('approved-value')
  await click('Connect')
  await page
    .getByText('http://weather.egress.invalid/public', { exact: true })
    .waitFor()
  await page.screenshot({ path: join(reports, 'guest-outbound.png') })
  await page.getByRole('button', { name: /^Revoke Primary / }).click()
  await click('Close')
  await settled(0)
  await click('Terminal')
  await shell(command + ' >limit.mjs || echo denied >limit.mjs')
  await click('Files')
  await saved('denied')
  await approve()
  await click('Reset')
  await click('Reset environment')
  await settled(0)
  await original()
  await page.getByText('Guest network off', { exact: true }).waitFor()
  await click('Files')
  assert.match(await editor.inputValue(), /199/)
  await approve()
  await page.close()
  await settled(0)
  assert.equal(calls.length, 1)
  assert.deepEqual(errors, [])
  assert.deepEqual(lab.leaks, [])
  assert.equal(events.filter((x) => x === 'weather opened').length, 3)
  assert.equal(events.filter((x) => x === 'weather closed').length, 3)
  console.log(
    'Linux guest read one approved route, lost access on revoke, reset into an empty device, and revoked on page close.',
  )
} catch (error) {
  if (!page.isClosed()) {
    console.error(
      (await page.locator('body').innerText()).slice(0, 1200),
      events,
      errors,
    )
    await page.screenshot({ path: join(reports, 'authority-failure.png') })
  }
  throw error
} finally {
  await browser.close()
  gateway.close()
  await lab.close()
  rmSync(home, { recursive: true, force: true })
}
