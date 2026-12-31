import { chromium } from 'playwright-core'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { serveWeb } from '../dist/runtime/apps/web/server.mjs'
import host from '../dist/runtime/packages/sidecar/host.cjs'
import type { Connection, Manager } from '../packages/sidecar/src/types.ts'
import assert from 'node:assert/strict'
import { testGuestInput } from './guest-input-smoke.ts'
import { testBundles } from './bundles-smoke.ts'
import { testSaves } from './saves-smoke.ts'
import { testSaveProperties } from './saves-properties.ts'
import { testAgentReview } from './agent-review-smoke.ts'
const base = mkdtempSync('/tmp/pc-work-')
const root = join(base, 'project')
mkdirSync(root)
const dist = resolve(process.argv[2] || 'dist/workspace')
const files = new Map<string, { type: string; bytes: Buffer }>()
for (const name of [
  'index.html',
  'config.mjs',
  'workspace.mjs',
  'workspace.css',
  'potty/worker.mjs',
  'potty/ghostty.wasm',
  'potty/unkernel.wasm',
]) {
  const type = {
    html: 'text/html',
    mjs: 'text/javascript',
    css: 'text/css',
    wasm: 'application/wasm',
  }[name.slice(name.lastIndexOf('.') + 1)]
  assert.ok(type)
  files.set('/' + name, { type, bytes: readFileSync(join(dist, name)) })
}
const server = createServer((req, res) => {
  const file = files.get(req.url ?? '')
  if (!file || req.method !== 'GET') return res.writeHead(404).end()
  res.writeHead(200, { 'Content-Type': file.type })
  res.end(file.bytes)
})
let browser, gateway, recovery
let project: Manager | undefined
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const appOrigin = 'http://127.0.0.1:' + address.port
  const manager: Manager = host.connectProject(
    host.projectBinding(root, { stateRoot: join(base, 'state') }),
    { cleanOnly: true, tasks: true },
  )
  project = manager
  gateway = await serveWeb(manager, {
    appOrigin,
    root,
    profile: { mode: 'clean' },
    allowTasks: true,
  })
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: base, TMPDIR: base, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: ['--no-proxy-server'],
  })
  await testSaveProperties(browser)
  const page = await browser.newPage()
  page.setDefaultTimeout(15000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const check = async (text: string | RegExp) =>
    page.locator('pre').filter({ hasText: text }).waitFor({ state: 'attached' })
  const input = async (cmd: string) => {
    await page.locator('textarea').focus()
    await page.keyboard.type(cmd, { delay: 10 })
    await page.keyboard.press('Enter')
  }
  async function quickTask(name: string, code: number | 'SIGTERM') {
    const signalled = code === 'SIGTERM'
    const finish = signalled ? 'kill -TERM $$' : 'exit ' + code
    await button('Run…').click()
    await page.getByLabel('Session name').fill(name)
    await page
      .getByLabel('Arguments')
      .fill(JSON.stringify(['/bin/sh', '-c', `echo ${name}-done; ${finish}`]))
    await button('Run').click()
    // History rows are final. Report the actual result instead of timing out
    // on an exact text locator when a worker returns an unexpected exit code.
    const result = page
      .locator('#jobs > div')
      .filter({ hasText: name })
      .locator('small')
    try {
      await result.waitFor()
    } catch (error) {
      const { history, sessions } = await manager.overview()
      console.error('Missing task result', {
        task: name,
        dialogOpen: await page.locator('dialog').isVisible(),
        historyRows: await page.locator('#jobs > div').count(),
        hostResult: history?.find((job) => job.name === name)?.exitCode,
        activeTasks: sessions.filter((s) => s.task).length,
      })
      throw error
    }
    assert.equal(
      await result.innerText(),
      signalled ? 'Signal 15' : 'Exit ' + code,
      name + ' result',
    )
    await page
      .locator('#message')
      .filter({ hasText: /Exited|Signal|Unknown session/ })
      .waitFor()
    assert.equal(
      await page.locator('#message').innerText(),
      signalled ? 'Signal 15' : 'Exited · ' + code,
    )
    await check(name + '-done')
    await button('Dismiss').click()
    await page.locator('#empty').waitFor()
  }
  await testGuestInput(browser, appOrigin)
  await page.goto(appOrigin + '/index.html')
  await check('potty$')
  await testBundles(page)
  await testAgentReview(page)
  await check('potty$')
  await testSaves(page)
  await check('potty$')
  await input('echo GUEST-$$')
  await check(/GUEST-\d+/)
  // Reopen before the next list refresh can clear the old Active badge.
  const firstGuest = page.locator('nav button').first()
  await firstGuest.filter({ hasText: 'Active' }).waitFor()
  await button('Detach').click()
  await firstGuest.click()
  const connection = page.locator('#message')
  await connection.filter({ hasText: /Connected|Watching/ }).waitFor()
  assert.match(await connection.innerText(), /^Connected · PID /)
  await check(/GUEST-\d+/)
  await button('Run…').click()
  await page.getByLabel('Session name').fill('Review')
  await button('Run').click()
  await page.locator('#name').filter({ hasText: 'Review' }).waitFor()
  await page.locator('nav button').nth(1).waitFor()
  await button('Detach').click()
  await firstGuest.click()
  await connection.filter({ hasText: 'Connected · PID' }).waitFor()
  await check(/GUEST-\d+/)
  const guestLimit = page.getByLabel('Guest session limit')
  await guestLimit.selectOption('1')
  await page.locator('header button.primary:disabled').waitFor()
  assert.ok(await button('Run…').isDisabled())
  await input('echo LIVE-$$')
  await check(/LIVE-\d+/)
  await guestLimit.selectOption('6')
  await page.locator('header button.primary:enabled').waitFor()
  await quickTask('Success', 0)
  await quickTask('Failure', 7)
  await page.locator('nav button').first().click()
  await check(/GUEST-\d+/)
  await button('Change backend').click()
  await page.locator('[name=link]').fill(gateway.url)
  await button('Connect to host').click()
  await button('＋ New shell').click()
  await check('potty$')
  const [session] = await manager.list()
  assert.ok(session)
  const { id, pid } = session
  assert.equal(await guestLimit.count(), 0)
  await manager.setSessionLimit(1)
  await page.locator('header button.primary:disabled').waitFor()
  await manager.setSessionLimit(4)
  await page.locator('header button.primary:enabled').waitFor()
  await input('echo HOST-$$')
  await check('HOST-' + pid)
  await button('Detach').click()
  for (let n = 0; n < 100 && (await manager.list())[0]?.attached; n++)
    await page.waitForTimeout(20)
  const native = await manager.open(() => {}, id)
  assert.equal(native.pid, pid)
  await page.locator('nav button').filter({ hasText: 'Active' }).waitFor()
  await page.locator('nav button').first().click()
  await page
    .locator('#message')
    .filter({ hasText: 'Watching · input disabled' })
    .waitFor()
  native.send({ type: 'input', text: 'echo NATIVE-$$\r' })
  await check('NATIVE-' + pid)
  await native.detach()
  await button('Take control').click()
  await page.locator('#message').filter({ hasText: 'Connected' }).waitFor()
  await input('echo RETURN-$$')
  await check('RETURN-' + pid)
  await quickTask('Host', 7)
  await quickTask('Terminated', 'SIGTERM')

  // Use the standalone gateway UI. Another client takes the last slot
  // between the browser's list refresh and the manager's spawn decision.
  await page.goto(gateway.url).catch(() => {
    throw Error('Could not navigate to the private gateway')
  })
  await check('RETURN-' + pid)
  // An OSC marker is a shell report. It must not replace the real job result.
  await input("printf '\\033]133;C\\007\\033]133;D;7\\007'")
  const command = page.locator('#commands').getByText('Exit 7', { exact: true })
  await command.waitFor()
  await page
    .locator('#jobs > div')
    .filter({ hasText: 'Terminated' })
    .getByText(/Signal 15/)
    .waitFor()
  // Hold the detach response so a second selection cannot race the old view.
  const release = Promise.withResolvers<void>()
  await page.route(
    '**/detach',
    async (route) => {
      await release.promise
      await route.continue()
    },
    { times: 1 },
  )
  const detaching = page.waitForRequest('**/detach')
  await button('Detach').click()
  await detaching
  try {
    assert.ok(await page.locator('#new').isDisabled())
    assert.ok(await page.locator('#detach').isDisabled())
  } finally {
    release.resolve()
  }
  await page.locator('#new:enabled').waitFor()
  await command.waitFor({ state: 'hidden' })
  await page
    .locator('#sessions button')
    .filter({ hasText: 'Detached · ' + pid })
    .click()
  await check('RETURN-' + pid)
  await command.waitFor()
  await input('MARK=kept')
  const extra: Connection[] = []
  await page.route(
    '**/open',
    async (route) => {
      for (let n = 0; n < 3; n++) extra.push(await manager.open(() => {}))
      await route.continue()
    },
    { times: 1 },
  )
  await page.locator('#new').click()
  await page.getByText('Session limit reached', { exact: true }).waitFor()
  const full = await manager.list()
  assert.equal(full.length, 4)
  assert.ok(full.some((s) => s.id === id && s.attached))
  assert.equal(await page.locator('potty-terminal').count(), 1)
  await check('RETURN-' + pid)
  await input('echo AFTER-$$-$MARK')
  await check('AFTER-' + pid + '-kept')
  await page.locator('#count').filter({ hasText: '4 / 4' }).waitFor()
  assert.ok(await page.locator('#new').isDisabled())
  await manager.setSessionLimit(2)
  await page.locator('#count').filter({ hasText: '4 / 2' }).waitFor()
  assert.ok(await page.locator('#new').isDisabled())
  await manager.setSessionLimit(4)
  const last = extra.pop()
  assert.ok(last)
  last.send({ type: 'kill' })
  await last.closed
  await page.locator('#new:enabled').waitFor()
  await page.locator('#new').click()
  await page
    .locator('#sessions button')
    .filter({ hasText: 'Detached · ' + pid })
    .waitFor()
  await check('potty$')
  await page.locator('#count').filter({ hasText: '4 / 4' }).waitFor()
  assert.ok(await page.locator('#new').isDisabled())
  const replaced = await manager.list()
  assert.equal(replaced.length, 4)
  assert.equal(replaced.find((s) => s.id === id)?.attached, false)
  await page
    .locator('#sessions button')
    .filter({ hasText: 'Detached · ' + pid })
    .click()
  await check('AFTER-' + pid + '-kept')

  // Use only an in-memory clipboard. Never read or replace the system clipboard.
  await page.evaluate(() => {
    let text = ''
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          text = value
        },
        readText: async () => text,
      },
    })
  })
  await button('Find').click()
  const search = page.getByLabel('Find on terminal screen')
  await search.fill('after-')
  await search.press('Escape')
  await search.waitFor({ state: 'hidden' })
  assert.equal(await search.inputValue(), '')
  assert.ok(
    await page
      .locator('textarea')
      .evaluate((el) => el === document.activeElement),
  )
  await input('clear; echo CLIPBOARD')
  await check(/^CLIPBOARD\n/)
  const canvas = page.locator('potty-terminal canvas')
  const box = await canvas.boundingBox()
  assert.ok(box)
  await page.keyboard.down('Shift')
  await page.mouse.move(box.x + 2, box.y + 5)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + 5)
  await page.mouse.up()
  await page.keyboard.up('Shift')
  await button('Copy').click()
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    'CLIPBOARD',
  )
  await page.locator('textarea').focus()
  await page.keyboard.type('echo PASTED-')
  await page.keyboard.press('Control+Shift+v')
  await check('echo PASTED-CLIPBOARD')
  await page.keyboard.press('Enter')
  await check(/\nPASTED-CLIPBOARD\n/)

  // Attach-only browser watcher at mobile width (<= 720px): keep identity
  // visible before control, stay connected while the controller detaches, then
  // promote to controller via Take control on the same live shell.
  recovery = await serveWeb(manager, {
    root,
    profile: { mode: 'clean' },
    attachOnly: true,
    sessionId: id,
    host: 'remote-host',
    account: 'dev',
  })
  const watcher = await browser.newPage({
    viewport: { width: 640, height: 720 },
  })
  watcher.setDefaultTimeout(15000)
  watcher.on('pageerror', (e) => errors.push(e.message))
  await watcher.goto(recovery.url)
  await watcher
    .locator('#message')
    .filter({ hasText: 'Ready · attach-only' })
    .waitFor()
  await watcher.locator('#identity').waitFor({ state: 'visible' })
  assert.equal(
    await watcher.locator('#identity').innerText(),
    'dev@remote-host · manager ' + manager.runId.slice(0, 8),
  )
  assert.equal(await watcher.locator('#new').isVisible(), false)
  assert.equal(await watcher.locator('#sessions button').count(), 1)
  await watcher.locator('#sessions button').first().click()
  await watcher
    .locator('#message')
    .filter({ hasText: 'Watching · another client has control' })
    .waitFor()
  await watcher
    .locator('pre')
    .filter({ hasText: 'PASTED-CLIPBOARD' })
    .waitFor({ state: 'attached' })
  await watcher.locator('#control').waitFor({ state: 'visible' })
  assert.ok(await watcher.locator('#control').isDisabled())
  // Detach the first controller while the watcher stays connected.
  await button('Detach').click()
  await watcher.locator('#control:enabled').waitFor()
  // Clicking the active watched session row stays focus-only; promotion requires Take control.
  await watcher.locator('#sessions button').first().click()
  assert.equal(
    await watcher.locator('#message').innerText(),
    'Watching · control available',
  )
  assert.ok(await watcher.locator('#control').isEnabled())
  await watcher.locator('#control').click()
  await watcher
    .locator('#message')
    .filter({ hasText: /^Connected · \// })
    .waitFor()
  await watcher.locator('#control').waitFor({ state: 'hidden' })
  await watcher.locator('textarea').focus()
  await watcher.keyboard.type('echo TAKEOVER-$$-$MARK', { delay: 10 })
  await watcher.keyboard.press('Enter')
  await watcher
    .locator('pre')
    .filter({ hasText: 'TAKEOVER-' + pid + '-kept' })
    .waitFor({ state: 'attached' })
  await watcher.getByRole('button', { name: 'Detach', exact: true }).click()
  await watcher.close()

  for (const shell of extra) await shell.detach()
  assert.deepEqual(errors, [])
  console.log(
    'Workspace: guest and host task exits, handoff, observer promotion and standalone shell capacity passed',
    pid,
  )
} finally {
  await browser?.close()
  await recovery?.close()
  await gateway?.close()
  await project?.close()
  server.close()
  server.closeAllConnections()
  rmSync(base, { recursive: true, force: true })
}
