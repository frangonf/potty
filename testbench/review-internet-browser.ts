// An authenticated, disposable private installation. No public DNS, API,
// tenant, overlay, credentials or application process outside the guest.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type Browser } from 'playwright-core'
import { provision } from './review-https.ts'
import { outputDirectory } from './fixture.mjs'
import { createReviewGateway } from '../services/review-gateway/server.ts'

const home = mkdtempSync(join(tmpdir(), 'review-internet-'))
const reports = '.potty-dev/review'
outputDirectory()
mkdirSync(reports, { recursive: true })
const lab = await provision(home)
const lookups: string[] = []
const calls: string[] = []
const audit: string[] = []
const rpc = {
  review: lab.review,
  users: ['reviewer-1'],
  service: 'egress',
  allowWrites: false,
  ttlSeconds: 120,
  maxCalls: 32,
  maxActive: 2,
  maxUpload: 1,
  maxDownload: 4096,
  timeoutMs: 5000,
}
const gateway = createReviewGateway({
  policy: {
    version: 1,
    origin: lab.origin,
    services: [
      { ...rpc, id: 'web', target: { kind: 'internet' }, path: '/https' },
      {
        ...rpc,
        id: 'weather',
        target: {
          kind: 'https',
          hostname: 'api.example.org',
          port: 443,
          address: '93.184.216.34',
        },
        path: '/public',
      },
    ],
  },
  proxyKey: lab.proxyKey,
  expires: (id) => (id === lab.review ? lab.expiresAt : 0),
  audit: (event) => audit.push(JSON.stringify(event)),
  internet: {
    config: {
      resolver: '93.184.216.36',
      excludeDomains: ['operator.site.org'],
      excludeNetworks: ['93.184.215.0/24'],
    },
    async lookup(_resolver, name) {
      lookups.push(name)
      return name === 'assets.synthetic-samples.org.'
        ? ['93.184.216.35']
        : ['93.184.216.35', '10.0.0.2']
    },
  },
  async https(target, request) {
    calls.push(target.hostname + ' ' + request.url)
    assert.equal(target.address, '93.184.216.35')
    assert.deepEqual([...request.headers], [])
    return new Response('synthetic read', {
      headers: { 'content-type': 'text/plain' },
    })
  },
})
async function settled(grants: number) {
  for (let i = 0; i < 200; i++) {
    const result = gateway.stats()
    if (result.grants === grants && !result.active) return
    await delay(50)
  }
  assert.fail(
    'Unexpected authorization state ' + JSON.stringify(gateway.stats()),
  )
}
let browser: Browser | undefined
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { PATH: process.env.PATH, HOME: home, TMPDIR: home, LANG: 'C.UTF-8' },
    args: await lab.start(gateway.server),
  })
  const page = await browser.newPage({ viewport: { width: 1360, height: 840 } })
  page.setDefaultTimeout(30000)
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('request', (req) => {
    const url = new URL(req.url())
    if (
      ['https:', 'http:'].includes(url.protocol) &&
      url.origin !== lab.origin &&
      !url.hostname.endsWith('.potty-apps.test')
    )
      errors.push(url.origin)
  })
  await page.context().addCookies([lab.cookie])
  const primary = page.getByTestId('primary')
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const shell = async (command: string) => {
    await primary.locator('.shell textarea').focus()
    await page.keyboard.insertText(command)
    await page.keyboard.press('Enter')
  }
  await page.goto(lab.origin + '/?review=' + lab.review)
  const opt = page.getByLabel('Prepare restricted guest networking')
  assert.equal(await opt.isChecked(), false)
  await opt.check()
  await button('Start review').click()
  await primary
    .frameLocator('iframe')
    .frameLocator('iframe')
    .getByText('Call Ana')
    .waitFor({ timeout: 135000 })
  assert.deepEqual(audit, [])
  await button('Connect').click()
  await button('Guest outbound').click()
  const select = page.getByLabel('Approved guest destination')
  await select.selectOption('web')
  const consent = page.getByRole('checkbox', { name: /choose public HTTPS/ })
  const approve = button('Allow public HTTPS')
  assert(await approve.isDisabled())
  await consent.check()
  assert(await approve.isEnabled())
  await select.selectOption('weather')
  assert.equal(await consent.count(), 0)
  assert.equal(await button('Allow guest access').count(), 1)
  await select.selectOption('web')
  assert(await approve.isDisabled())
  await consent.check()
  await button('← All connections').click()
  await button('Guest outbound').click()
  await select.selectOption('web')
  assert(await approve.isDisabled())
  await consent.check()
  await page.screenshot({ path: join(reports, 'internet-consent.png') })
  assert.deepEqual(audit, [])
  await approve.click()
  await button('Public HTTPS on').waitFor()
  await settled(1)
  assert.equal(lookups.length, 0)
  const base = 'http://web.egress.invalid/https/'
  const denied = 'wget -qO- ' + base + 'private.synthetic-samples.org/a'
  const read =
    'wget -qO- ' + base + 'assets.synthetic-samples.org/banner?version=7'
  await shell(denied + ' >/dev/null || ' + read + ' >limit.mjs')
  for (let i = 0; i < 300 && !calls.length; i++) await delay(50)
  await settled(1)
  assert.deepEqual(lookups, [
    'private.synthetic-samples.org.',
    'assets.synthetic-samples.org.',
  ])
  assert.deepEqual(calls, [
    'assets.synthetic-samples.org http://localhost/banner?version=7',
  ])
  await button('Files').click()
  const file = primary.getByRole('textbox', { name: 'File contents' })
  // The gateway settles before Linux writes the reply. Reload until then.
  async function saved(expected: string) {
    for (let i = 0; i < 80; i++) {
      await primary
        .getByText('Working…', { exact: true })
        .waitFor({ state: 'hidden' })
      if ((await file.inputValue()).trim() === expected) return
      await delay(150)
      await button('Reload file').click()
    }
    assert.equal((await file.inputValue()).trim(), expected)
  }
  await saved('synthetic read')
  await button('Public HTTPS on').click()
  await page
    .getByText('assets.synthetic-samples.org', { exact: true })
    .waitFor()
  await page.getByText(/2 requests/).waitFor()
  assert.doesNotMatch(
    await page.getByRole('dialog').innerText(),
    /version=7|banner/,
  )
  await page.screenshot({ path: join(reports, 'internet-active.png') })
  await page.getByRole('button', { name: /^Revoke Primary / }).click()
  await button('Close').click()
  await settled(0)
  await page.getByText('Guest network off', { exact: true }).waitFor()
  await button('Terminal').click()
  await shell(read + ' >limit.mjs || echo offline >limit.mjs')
  await button('Files').click()
  await saved('offline')
  assert.equal(calls.length, 1)
  assert.equal(lookups.length, 2)
  await button('Stop').click()
  await button('Stop review').click()
  await button('Start review').waitFor()
  assert.deepEqual(page.workers(), [])
  assert.deepEqual(errors, [])
  assert.deepEqual(lab.leaks, [])
  assert.doesNotMatch(audit.join(' '), /synthetic-samples|banner|version=7/)
  console.log(
    'Verified explicit internet consent, host display, mixed DNS denial, one synthetic HTTPS read and offline revocation in browser Linux',
  )
} finally {
  await browser?.close()
  gateway.close()
  lab.close()
  rmSync(home, { recursive: true, force: true })
}
