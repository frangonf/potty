// Three independent browser contexts, each with a fresh Linux guest and
// Iroh identity. Only the loopback static server and real relay are shared.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { connect, createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type Page } from 'playwright-core'
import { serveIroh } from '../packaging/iroh-server.mjs'

const lab = await serveIroh()
const home = mkdtempSync(join(tmpdir(), 'potty-iroh-'))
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
// A slow download from the relay. Uploads and acknowledgments stay fast.
const link = createServer()
async function slowRelay(url: string) {
  const bytesPerSecond = 100 * 1024
  link.on('connection', (page) => {
    const relay = connect(Number(new URL(url).port), '127.0.0.1')
    page.pipe(relay)
    page.on('error', () => relay.destroy())
    page.on('close', () => relay.destroy())
    async function download() {
      for await (const chunk of relay) {
        page.write(chunk)
        await delay((chunk.length / bytesPerSecond) * 1000)
      }
    }
    download()
      .catch(() => {})
      .finally(() => page.destroy())
  })
  link.listen(0, '127.0.0.1')
  await once(link, 'listening')
  return 'http://127.0.0.1:' + (link.address() as AddressInfo).port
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
  async function start(mode: 'publish' | 'dial', site = lab) {
    const page = await chrome.newPage()
    pages.push(page)
    page.setDefaultTimeout(25000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (req) => {
      if (
        new URL(req.url()).origin !== site.origin &&
        req.url() !== site.relay + '/ping'
      )
        errors.push(req.url())
    })
    await page.goto(site.origin)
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

  // Draining these takes about 20 seconds after the publisher's last write.
  // One file alone could fit in the relay's queue and hide an early close.
  const slow = await serveIroh(slowRelay)
  try {
    const sender = await start('publish', slow)
    const receiver = await start('dial', slow)
    receiver.page.setDefaultTimeout(60000)
    await pair(sender.page, receiver.id)
    await pair(receiver.page, sender.id)
    const sent = (await sender.page.locator('pre').textContent())!.match(
      /[a-f0-9]{64}/,
    )![0]
    await run(
      receiver.page,
      '(for i in 1 2 3 4 5 6 7 8; do busybox wget -T 60 -q -O /tmp/f$i ' +
        'http://peer.potty.test:8080/file & done; wait); echo ' +
        `drained-$(busybox sha256sum /tmp/f* | busybox grep -c ${sent})`,
      /drained-\d/,
    )
    const drained = await receiver.page.locator('pre').textContent()
    assert.equal(drained!.match(/drained-\d/)![0], 'drained-8')
    await stop(sender.page)
    await stop(receiver.page)
  } finally {
    link.close()
    await slow.close()
  }
  assert.deepEqual(errors, [])
  console.log(
    'Verified Iroh HTTP, matching guest digests, slow parallel downloads, peer and port denial, and teardown in Chromium',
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
