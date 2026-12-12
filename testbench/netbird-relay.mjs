// Real browser clients and NetBird relay, synthetic loopback management.
// Do not read environment credentials or use any installed NetBird profile.
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { mkdtempSync, rmSync } from 'node:fs'
import { repo } from '../packaging/portable.mjs'
import assert from 'node:assert/strict'

const root = join(repo, 'dist/netbird-lab')
const profile = mkdtempSync('/tmp/potty-netbird-lab-')
const env = {
  HOME: profile,
  TMPDIR: profile,
  PATH: '/usr/bin:/bin',
  LANG: 'C.UTF-8',
}
const child = spawn(
  join(root, 'lab'),
  [join(repo, 'dist/netbird'), join(root, 'target.wasm')],
  { env, stdio: ['ignore', 'pipe', 'inherit'] },
)
const ready = Promise.withResolvers()
const lines = []
const output = createInterface({ input: child.stdout })
output.on('line', (line) => {
  if (line.startsWith('https://127.0.0.1:')) ready.resolve(line.split(' '))
  else lines.push(line)
})
child.on('error', ready.reject)
child.once('exit', () =>
  ready.reject(Error('NetBird fixture stopped before startup')),
)
let browser
try {
  const [origin, hash] = await ready.promise
  assert.match(origin, /^https:\/\/127\.0\.0\.1:\d+$/)
  assert.match(hash, /^[A-Za-z0-9+/]{43}=$/)
  // Trust only this test certificate in this disposable browser.
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env,
    args: [
      '--ignore-certificate-errors-spki-list=' + hash,
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    ],
  })
  const page = await browser.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(origin)
  const listening = page.waitForEvent('console', {
    predicate: (m) => m.text() === 'target listening',
    timeout: 30000,
  })
  await page.evaluate(() => {
    window.target = new Worker('/target.mjs', { type: 'module' })
  })
  await page.getByLabel('Management URL').fill(origin)
  await page
    .getByLabel('One-off setup key')
    .fill('00000000-0000-4000-8000-000000000001')
  await page.getByRole('button', { name: 'Join network' }).click()
  await Promise.all([
    listening,
    page.locator('textarea').waitFor({ state: 'attached' }),
  ])
  const term = page.locator('pre')
  const input = async (cmd) => {
    await page.locator('textarea').focus()
    await page.keyboard.type(cmd, { delay: 10 })
    await page.keyboard.press('Enter')
  }
  await input('ping -c 3 -W 2 100.99.0.2')
  await term
    .filter({ hasText: /bytes from 100\.99\.0\.2/ })
    .waitFor({ state: 'attached' })
  await term
    .filter({ hasText: /packets transmitted/ })
    .waitFor({ state: 'attached' })
  await input('busybox wget -T 12 -q -O - http://peer2.potty.test:8080/')
  await term
    .filter({ hasText: 'netbird-relay-ok' })
    .waitFor({ state: 'attached' })
  await input('echo hello | busybox nc -u -w 3 100.99.0.2 9090')
  await term
    .filter({ hasText: 'netbird-udp-ok' })
    .waitFor({ state: 'attached' })
  for (const path of ['/ws-proxy/management', '/ws-proxy/signal', 'relay'])
    assert.ok(lines.filter((item) => item === path).length >= 2, path)
  for (const i of [1, 2]) {
    assert.ok(lines.includes('registered ' + i))
    assert.ok(lines.includes('sync ' + i))
  }
  assert.deepEqual(errors, [])
  console.log(
    'Two NetBird WASM peers on loopback passed registration, signal, relay, ping, HTTP by peer name and UDP',
  )
} finally {
  child.kill()
  await browser?.close()
  rmSync(profile, { recursive: true, force: true })
}
