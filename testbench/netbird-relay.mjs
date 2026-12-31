// Real browser clients and NetBird relay, synthetic loopback management.
// Do not read environment credentials or use any installed NetBird profile.
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { mkdtempSync, rmSync } from 'node:fs'
import { repo } from '../packaging/portable.mjs'
import { rejectionProbe, rejected } from './netbird-relay/rejection.mjs'
import assert from 'node:assert/strict'

const root = join(repo, 'dist/netbird-lab')
const scenarios = [
  'publish',
  'subnet',
  'device',
  'identity',
  'rejected',
  'permitted',
  'no-icmp',
  'empty',
  'exit',
  'offered',
]
const only = process.argv.slice(2)
for (const name of only)
  assert.ok([...scenarios, 'performance'].includes(name), 'Unknown scenario')
for (const scenario of only.length ? only : scenarios) await check(scenario)
async function check(scenario) {
  const profile = mkdtempSync('/tmp/potty-netbird-lab-')
  const env = {
    HOME: profile,
    TMPDIR: profile,
    PATH: '/usr/bin:/bin',
    LANG: 'C.UTF-8',
  }
  const child = spawn(
    join(root, 'lab'),
    [join(repo, 'dist/netbird'), join(root, 'target.wasm'), scenario],
    { env, stdio: ['pipe', 'pipe', 'inherit'] },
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
    if (scenario === 'rejected') {
      await page.getByLabel('Management URL').fill(origin)
      await page
        .getByLabel('One-off setup key')
        .fill('00000000-0000-4000-8000-000000000003')
      await page.getByRole('button', { name: 'Join network' }).click()
      await page.getByText(/Management rejected/).waitFor({ timeout: 15000 })
      assert.equal(await page.locator('textarea').count(), 0)
      assert.equal(await page.getByLabel('One-off setup key').inputValue(), '')
      assert.ok(!lines.some((line) => line.startsWith('registered')))
      console.log('Rejected enrollment stays out of the terminal')
      return
    }
    const listening = page.waitForEvent('console', {
      predicate: (m) => m.text() === 'target listening',
      timeout: 30000,
    })
    await page.evaluate(() => {
      window.target = new Worker('/target.mjs', { type: 'module' })
    })
    await page.getByLabel('Management URL').fill(origin)
    if (scenario === 'subnet') {
      await page.getByText('Private DNS', { exact: true }).click()
      await page.getByLabel('Domain suffix').fill('office.test')
      await page.getByLabel('Private resolver').fill('10.44.0.53')
    }
    if (scenario === 'publish') {
      await page.getByText('Publish a guest service').click()
      await page.getByLabel('Guest TCP port').fill('8081')
    }
    const pass = 'synthetic local lab phrase'
    if (scenario === 'identity') {
      await page.getByLabel('Peer identity').selectOption('save')
      await page.getByLabel('Peer passphrase').fill(pass)
    }
    const exit = scenario === 'exit' || scenario === 'offered'
    if (exit) {
      await page.getByLabel('Use NetBird exit node').check()
      await page.getByLabel('Public DNS resolver').fill('203.0.113.42')
    }
    if (scenario === 'device')
      await page.getByLabel('Sign in with device code').check()
    else
      await page
        .getByLabel('One-off setup key')
        .fill('00000000-0000-4000-8000-000000000001')
    const start = performance.now()
    await page.getByRole('button', { name: 'Join network' }).click()
    if (scenario === 'device') {
      await page.getByText('TEST-JOIN').waitFor({ timeout: 15000 })
      assert.equal(
        await page.getByRole('link', { name: origin }).getAttribute('href'),
        origin + '/verify',
      )
    }
    await Promise.all([
      listening,
      page.locator('textarea').waitFor({ state: 'attached' }),
    ])
    const term = page.locator('pre')
    let shellMs
    if (scenario === 'performance') {
      await term.filter({ hasText: 'potty$' }).waitFor({ state: 'attached' })
      shellMs = Math.round(performance.now() - start)
    }
    const input = async (cmd) => {
      await page.locator('textarea').focus()
      await page.keyboard.type(cmd, { delay: 10 })
      await page.keyboard.press('Enter')
    }
    const panel = page.getByRole('region', { name: 'NetBird status' })
    const see = (text) =>
      panel.getByText(text).first().waitFor({ timeout: 15000 })
    await see('100.99.0.1')
    await see('peer1.potty.test')
    await see('Map synced')
    await see('Management online')
    await see('Signal online')
    await page
      .locator('#mode')
      .filter({ hasText: 'NetBird · 100.99.0.1' })
      .waitFor()
    await see(scenario === 'empty' ? '0 peers visible' : '1 peer visible')
    if (scenario !== 'empty') await see('1 connected')
    if (scenario === 'performance') {
      const connectedMs = Math.round(performance.now() - start)
      const memory = () =>
        panel
          .locator('[data-wasm-bytes]')
          .evaluate((el) => Number(el.dataset.wasmBytes))
      const before = await memory()
      const elapsedMs = []
      for (let i = 0; i < 3; i++) {
        await page.locator('textarea').focus()
        await page.keyboard.type(
          'n=$(busybox wget -q -T 40 -O - http://100.99.0.2:8080/payload | busybox wc -c) && echo sample-' +
            i +
            '-$((n))',
          { delay: 4 },
        )
        const at = performance.now()
        await page.keyboard.press('Enter')
        await page.waitForFunction(
          (marker) =>
            document.querySelector('pre')?.textContent.includes(marker),
          'sample-' + i + '-4194304',
          { timeout: 45000 },
        )
        elapsedMs.push(Math.round(performance.now() - at))
      }
      // Wait for a new five-second status sample.
      await page.waitForTimeout(5500)
      const after = await memory()
      assert.ok(before > 0 && after >= before)
      assert.ok(lines.filter((l) => l === 'relay').length >= 2)
      assert.deepEqual(errors, [])
      console.log(
        'NetBird performance ' +
          JSON.stringify({
            chromium: browser.version(),
            shellMs,
            connectedMs,
            peerWasmBytes: [before, after],
            payloadBytes: 4194304,
            elapsedMs,
            MiBps: elapsedMs.map((ms) => Number((4000 / ms).toFixed(2))),
          }),
      )
      return
    }
    if (scenario === 'publish') {
      await input(
        'printf "HTTP/1.0 200 OK\\r\\nContent-Length: 12\\r\\n\\r\\nguest-%s-ok\\n" $((20+22)) | busybox nc -l -p 8081 >/tmp/visit &',
      )
      await input('busybox wget -T 12 -O - http://100.99.0.2:8080/visit')
      await term
        .filter({ hasText: 'guest-42-ok' })
        .waitFor({ state: 'attached', timeout: 16000 })
        .catch(async (e) => {
          console.error((await term.textContent()).slice(-600))
          throw e
        })
      await see('Published TCP · 8081')
      await input("grep -q 'GET / HTTP' /tmp/visit && echo received-$((20+22))")
      await term
        .filter({ hasText: 'received-42' })
        .waitFor({ state: 'attached', timeout: 5000 })
      console.log(
        'NetBird target exchanged HTTP with a published guest loopback service',
      )
      return
    }
    if (scenario === 'subnet') {
      await see('10.44.0.0/24')
      await input('busybox wget -T 10 -q -O - http://git.office.test:8080/')
      await term
        .filter({ hasText: 'netbird-relay-ok' })
        .waitFor({ state: 'attached', timeout: 15000 })
      console.log(
        'NetBird split DNS and private subnet HTTP passed without an exit',
      )
      return
    }
    if (scenario === 'device') {
      assert.equal(await page.getByText('TEST-JOIN').count(), 0)
      console.log('NetBird device code and token exchange passed')
      return
    }
    if (scenario === 'identity') {
      page.once('dialog', (d) => d.accept())
      await page.getByRole('button', { name: 'Disconnect' }).click()
      await page.getByLabel('Management URL').fill(origin)
      await page.getByLabel('Peer identity').selectOption('restore')
      await page.getByLabel('Peer passphrase').fill(pass)
      await page.getByRole('button', { name: 'Join network' }).click()
      await see('100.99.0.1').catch(async (e) => {
        console.error(
          await page.getByRole('status').allTextContents(),
          lines.filter((l) => /^(registered|sync) /.test(l)),
        )
        throw e
      })
      await see('1 connected')
      assert.equal(lines.filter((l) => l === 'registered 1').length, 1)
      console.log(
        'NetBird reconnected with the original key without a second enrollment',
      )
      return
    }
    if (exit) {
      if (scenario === 'offered') {
        await see('Waiting for exit node')
        await input('ping -c 2 -W 2 203.0.113.42')
        await term
          .filter({ hasText: '100% packet loss' })
          .waitFor({ state: 'attached' })
        await see('No active exit route')
        const routes = panel.getByLabel('Exit route')
        await routes.selectOption('test-exit')
        await see('Exit via 100.99.0.2')
        await input('ping -c 2 -W 2 203.0.113.42')
        await term
          .filter({ hasText: 'bytes from 203.0.113.42' })
          .waitFor({ state: 'attached', timeout: 12000 })
        await routes.selectOption('')
        await see('Waiting for exit node')
        await input('ping -c 1 -W 1 203.0.113.42')
        await see('No route')
        console.log(
          'An offered exit stayed inactive until selected and blocked public traffic again after deselection',
        )
        return
      }
      await see('Exit via 100.99.0.2')
      await panel.getByText('Check public IP').click()
      const command = await panel.locator('code').innerText()
      assert.equal(
        command,
        'ip=$(busybox wget -T 12 -O - https://api.ipify.org) && echo "$ip"',
      )
      await panel.getByText('Check public IP').click()
      await input('ping -c 3 -W 2 203.0.113.42')
      await term
        .filter({ hasText: 'bytes from 203.0.113.42' })
        .waitFor({ state: 'attached', timeout: 12000 })
      await see('Echo reply')
      await input('busybox wget -T 12 -q -O - http://www.example.com:8080/')
      await term
        .filter({ hasText: 'netbird-exit-ok' })
        .waitFor({ state: 'attached', timeout: 15000 })
      await input('cat /etc/alpine-release')
      await term
        .filter({ hasText: '3.24.4' })
        .waitFor({ state: 'attached', timeout: 5000 })
      await input(rejectionProbe)
      await term
        .filter({ hasText: /^tls-check-\d+-\d+$/m })
        .waitFor({ state: 'attached', timeout: 12000 })
      assert.match(
        await term.textContent(),
        rejected,
        'Expected a certificate verification failure with no response body',
      )
      assert.doesNotMatch(await term.textContent(), /203\.0\.113\.17/)
      // Trust only this disposable server for one command in the test guest.
      await input(
        'busybox wget -q -T 8 -O /tmp/fixture.pem http://www.example.com:8080/fixture.pem && echo fixture-ready',
      )
      await term
        .filter({ hasText: /\nfixture-ready\s*\npotty\$/ })
        .waitFor({ state: 'attached', timeout: 12000 })
      await input(
        command
          .replace('api.ipify.org', 'www.example.com')
          .replace('busybox', 'SSL_CERT_FILE=/tmp/fixture.pem busybox'),
      )
      await term
        .filter({ hasText: '203.0.113.17' })
        .waitFor({ state: 'attached', timeout: 12000 })
      child.stdin.end('withdraw\n')
      await see('Waiting for exit node')
      await see('1 connected')
      await input('ping -c 2 -W 2 203.0.113.42')
      await term
        .filter({ hasText: '100% packet loss' })
        .waitFor({ state: 'attached', timeout: 12000 })
      await see('Ping failed')
      assert.deepEqual(errors, [])
      console.log(
        'Exit route passed ICMP, DNS, HTTP and certificate-checked HTTPS, then blocked after withdrawal',
      )
      return
    }
    await input('ping -c 3 -W 2 100.99.0.2')
    if (scenario === 'permitted')
      await term
        .filter({ hasText: /bytes from 100\.99\.0\.2/ })
        .waitFor({ state: 'attached' })
    await term
      .filter({ hasText: /packets transmitted/ })
      .waitFor({ state: 'attached' })
    await see('100.99.0.2')
    if (scenario === 'permitted') await see('Echo reply')
    else {
      assert.match(await term.textContent(), /100% packet loss/)
      await see('No echo reply')
      if (scenario === 'empty') {
        await see(/not in the peer map/)
        console.log('Empty map reported separately from failed enrollment')
        return
      }
      await see(/ICMP/)
    }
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
      'Two NetBird WASM peers passed registration, signal, relay, HTTP, UDP and the expected ping outcome for ' +
        scenario,
    )
  } finally {
    child.kill()
    await browser?.close()
    rmSync(profile, { recursive: true, force: true })
  }
}
