// Three independent browser contexts, each with a fresh Linux guest and
// Iroh identity. Only the loopback static server and real relay are shared.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Page } from 'playwright-core'
import { serveIroh } from '../packaging/iroh-server.mjs'

const home = mkdtempSync(join(tmpdir(), 'potty-iroh-'))
const lab = await serveIroh()
const errors: string[] = []
let browser
const pages: Page[] = []

function screen(page: Page, hasText: string | RegExp) {
  return page.locator('pre').filter({ hasText }).waitFor({ state: 'attached' })
}
async function run(page: Page, command: string, marker: string | RegExp) {
  await page.locator('textarea').focus()
  await page.keyboard.type(command, { delay: 5 })
  await page.keyboard.press('Enter')
  await screen(page, marker)
}
async function pair(
  page: Page,
  id: string,
  expected = /Peer (allowed|selected)/,
) {
  await page.getByLabel('Peer ID', { exact: true }).fill(id)
  await page.getByRole('button', { name: 'Pair', exact: true }).click()
  await page.locator('output').filter({ hasText: expected }).waitFor()
}
async function stop(page: Page) {
  assert.equal(page.workers().length, 1)
  const closed = page.workers()[0]!.waitForEvent('close', { timeout: 7000 })
  await page.getByRole('button', { name: 'Stop' }).click()
  await closed
  assert.equal(page.workers().length, 0)
}
try {
  const chrome = (browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: [
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  }))
  async function start(mode: 'publish' | 'dial') {
    const page = await chrome.newPage()
    pages.push(page)
    page.setDefaultTimeout(25000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (req) => {
      if (
        new URL(req.url()).origin !== lab.origin &&
        req.url() !== lab.relay + '/ping'
      )
        errors.push(req.url())
    })
    await page.goto(lab.origin)
    assert.equal(page.workers().length, 0)
    await page.getByLabel('Role').selectOption(mode)
    await page.getByRole('button', { name: 'Start' }).click()
    await screen(page, 'potty$')
    const id = await page.getByLabel('Your ID').inputValue()
    assert.match(id, /^[a-f0-9]{64}$/)
    return { page, id }
  }
  const server = await start('publish')
  const client = await start('dial')
  const other = await start('dial')
  assert.equal(new Set([server.id, client.id, other.id]).size, 3)
  const digest = (await server.page.locator('pre').textContent())!.match(
    /[a-f0-9]{64}/,
  )?.[0]
  assert.ok(digest)
  await pair(server.page, server.id, /different/i)
  await pair(server.page, client.id)
  await pair(other.page, server.id)
  await run(other.page, 'get || echo denied-$((4+3))', 'denied-7')
  await run(
    server.page,
    'test ! -s /tmp/requests && echo private-$((4+4))',
    'private-8',
  )
  await run(client.page, 'get || echo unpaired-$((4+5))', 'unpaired-9')
  await pair(client.page, server.id)
  await run(
    client.page,
    'busybox wget -T 3 -O - http://peer.potty.test:8081/ || echo blocked-$((5+5))',
    'blocked-10',
  )
  await run(
    server.page,
    'test ! -s /tmp/requests && echo isolated-$((7+7))',
    'isolated-14',
  )
  await run(client.page, 'get', digest)
  await run(client.page, 'get && echo again-$((5+6))', 'again-11')
  await run(
    server.page,
    'test "$(busybox grep -cx GET /tmp/requests)" = 2 && echo served-$((6+6))',
    'served-12',
  )
  const output = await client.page.locator('pre').textContent()
  assert.equal(output!.split(digest).length - 1, 2)
  await client.page.screenshot({ path: 'dist/iroh-client.png', fullPage: true })
  await stop(server.page)
  await run(client.page, 'get || echo gone-$((6+7))', 'gone-13')
  await stop(client.page)
  await stop(other.page)
  assert.equal(await other.page.getByLabel('Your ID').inputValue(), '')
  await other.page.getByRole('button', { name: 'Start' }).click()
  await screen(other.page, 'potty$')
  assert.notEqual(await other.page.getByLabel('Your ID').inputValue(), other.id)
  await stop(other.page)
  assert.deepEqual(errors, [])
  console.log(
    'Verified Iroh HTTP, matching guest digests, peer and port denial, and teardown in Chromium',
    chrome.version(),
  )
} catch (error) {
  for (const page of pages)
    console.error(
      await page
        .locator('main')
        .innerText()
        .catch(() => ''),
      errors,
    )
  throw error
} finally {
  await browser?.close()
  await lab.close()
  rmSync(home, { recursive: true, force: true })
}
