// Two isolated clients on a clean foreground project. Optional browser
// coverage also runs the ordinary controls on a second disposable project.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type Page } from 'playwright-core'
import runtime from '../dist/runtime/packages/sidecar/host.cjs'
import { serveWeb } from '../dist/runtime/apps/web/server.mjs'
import type { Manager } from '../packages/sidecar/src/types.ts'
import { exerciseControls } from './web-controls.ts'
import { WebCoverage } from './web-coverage.ts'

const host = runtime as typeof import('../packages/sidecar/src/host.ts').default

const transferKeys = 'abcdefghij'
const expectedKeys = transferKeys + 'yrw'
const duplicateLastKey = process.argv.includes('--duplicate-last-key')

function bounded<T>(result: Promise<T>, message: string) {
  return Promise.race([
    result,
    delay(8000, undefined, { ref: false }).then(() => {
      throw Error(message)
    }),
  ])
}

async function watchStatus(page: Page, busy: boolean) {
  const hasText = busy
    ? 'Watching · another client has control'
    : 'Watching · control available'
  await page.locator('#message').filter({ hasText }).waitFor()
  await page.locator(busy ? '#control:disabled' : '#control:enabled').waitFor()
}

async function checkRefusedClaim(page: Page) {
  // At the gateway stream limit the shell is still free. A successful
  // follow-up poll should enable retry without erasing the refusal.
  await watchStatus(page, false)
  await page.route(
    '**/open',
    (route) => route.fulfill({ status: 429, json: {} }),
    { times: 1 },
  )
  const [refusal] = await Promise.all([
    page.waitForResponse('**/open'),
    page.locator('#control').click(),
  ])
  assert.equal(refusal.status(), 429)
  await page.locator('#control:enabled').waitFor()
  assert.equal(
    await page.locator('#message').textContent(),
    'Connection refused (429)',
  )
}

async function checkListRecovery(page: Page) {
  const retry = Promise.withResolvers<void>()
  let fail = true
  await page.route(
    '**/list',
    async (route) => {
      if (fail) {
        fail = false
        return route.fulfill({
          status: 503,
          json: { message: 'Temporary list failure' },
        })
      }
      await retry.promise
      await route.fallback()
    },
    { times: 2 },
  )
  try {
    await page
      .locator('#message')
      .filter({ hasText: 'Temporary list failure' })
      .waitFor()
    assert(await page.locator('#control').isDisabled())
    assert.equal(await page.locator('#sessions button').count(), 0)
  } finally {
    retry.resolve()
  }
  await watchStatus(page, false)
}

async function exercise(base: string, manager: Manager, root: string) {
  const seed = await manager.open(
    () => {},
    undefined,
    { mode: 'clean' },
    { name: 'handoff' },
  )
  seed.send({
    type: 'input',
    text:
      'stty -echo; printf "\\033]133;C\\007\\033]133;D;7\\007"; ' +
      'n=0; seen=; printf "\\nS%s-0!\\n" "$$"; ' +
      'while IFS= read -rsn1 key; do ' +
      'if [[ "$key" == "~" ]]; then printf "\\nFINAL-%s:%s.\\n" "$n" "$seen"; break; fi; ' +
      'seen+="$key"; printf "\\nS%s-%s!%s\\n" "$$" "$((++n))" "$key"; done\r',
  })
  await seed.detach()
  const marker = (n: number, key = '') => 'S' + seed.pid + '-' + n + '!' + key
  const screen = (p: Page, n: number, key = '') =>
    p
      .locator('potty-terminal:not([hidden]) pre')
      .filter({ hasText: marker(n, key) })
      .waitFor({ state: 'attached' })
  const identity = async (attached: boolean, observers: number) => {
    for (let i = 0; i < 200; i++) {
      const rows = await manager.list()
      assert.equal(rows.length, 1)
      const session = rows[0]!
      assert(
        session.id === seed.id && session.pid === seed.pid,
        'Session or shell changed',
      )
      if (session.attached === attached && session.observers === observers)
        return [session.cols, session.rows]
      await delay(20)
    }
    throw Error('Unexpected controller or watcher count')
  }
  const browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: base, TMPDIR: base, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
    args: ['--no-proxy-server'],
  })
  const close = new Set<() => Promise<void>>()
  let errors = 0,
    opens = 0,
    deniedOpens = 0,
    frames = 0
  const firstScreens: number[] = [],
    transfers: number[] = []
  const coverage = process.argv.includes('--coverage')
    ? new WebCoverage()
    : null
  async function client(url: string, width: number) {
    const page = await browser.newPage({ viewport: { width, height: 780 } })
    page.setDefaultTimeout(10000)
    const origin = new URL(url).origin
    await page.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin
        ? route.continue()
        : route.abort(),
    )
    page.on('pageerror', () => errors++)
    await coverage?.start(page, origin)
    return { page, origin }
  }
  async function device(width: number) {
    const peer = host.connectProject(
      host.projectBinding(root, { stateRoot: join(base, 'state') }),
      { cleanOnly: true, existingOnly: true, runId: manager.runId },
    )
    assert(peer)
    close.add(() => peer.close())
    const gateway = await serveWeb(peer, {
      root,
      profile: { mode: 'clean' },
      sessionId: seed.id,
      attachOnly: true,
      account: 'guest',
      host: 'fixture',
    })
    close.add(gateway.close)
    const { page, origin } = await client(gateway.url, width)
    let writes = 0,
      grid: number[] = []
    page.on('request', (req) => {
      const path = new URL(req.url()).pathname
      if (path === '/send') {
        writes++
        for (const e of req.postDataJSON().events)
          if (e.type === 'resize') grid = [e.cols, e.rows]
      }
      if (path === '/open') {
        grid = []
        const data = req.postDataJSON()
        if (data.sessionId !== seed.id || data.managerId !== manager.runId)
          errors++
      }
    })
    // Inspect the first delivery of every new channel, keeping no wire data.
    page.on('response', (res) => {
      if (res.url().endsWith('/open')) {
        if (res.ok()) opens++
        else deniedOpens++
        return
      }
      if (
        !res.url().endsWith('/next') ||
        res.request().postDataJSON().base !== 0
      )
        return
      void res
        .json()
        .then((events) => {
          const first = events.find(
            (e: { type: string }) => e.type === 'rows' || e.type === 'snapshot',
          )
          if (first?.type === 'snapshot') frames++
          else errors++
        })
        .catch(() => errors++)
    })
    await page.goto(gateway.url).catch(() => {
      throw Error('Loopback navigation failed')
    })
    await page.locator('#sessions button').waitFor()
    assert(!new URL(page.url()).hash)
    assert(await page.locator('#new').isHidden())
    assert(
      (await page.locator('#identity').textContent())?.includes(
        'guest@fixture',
      ),
    )
    await page.locator('#connection summary').click()
    assert((await page.locator('#manager').textContent()) === manager.runId)
    assert((await page.locator('#session').textContent()) === seed.id)
    assert((await page.locator('#folder').textContent()) === 'demo')
    assert((await page.locator('#peer').textContent()) === 'guest@fixture')
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      'Identity overflow',
    )
    await page.locator('#connection summary').click()
    const watch = async (n: number) => {
      const start = performance.now()
      await page.locator('#sessions button').click()
      await screen(page, n)
      firstScreens.push(performance.now() - start)
      assert(
        await page.locator('#control').isVisible(),
        'Attach-only must open read-only',
      )
      assert(await page.locator('#end').isDisabled())
      assert(await page.locator('#rename').isDisabled())
      const reports = page.locator('#shell-reports')
      await reports.waitFor()
      if (!(await reports.evaluate((el) => (el as HTMLDetailsElement).open)))
        await reports.locator('summary').click()
      await page
        .locator('#commands small')
        .filter({ hasText: 'Exit 7' })
        .waitFor()
      assert((await reports.innerText()).includes('Reported by the shell'))
      if (width < 720) await reports.locator('summary').click()
    }
    const take = async (n: number) => {
      await watchStatus(page, false)
      await page.locator('#control').click()
      await page
        .locator('#message')
        .filter({ hasText: 'Connected · /' })
        .waitFor()
      await screen(page, n)
    }
    return {
      page,
      watch,
      take,
      writes: () => writes,
      grid: () => grid,
      async revoke() {
        await gateway.close()
        close.delete(gateway.close)
        await page
          .locator('#intro')
          .filter({ hasText: 'Disconnected' })
          .waitFor()
        const denied = await fetch(origin + '/', { redirect: 'error' }).then(
          () => false,
          () => true,
        )
        assert(denied, 'Revoked gateway still accepts requests')
      },
    }
  }
  try {
    let controller = await device(1130),
      observer = await device(390)
    await controller.watch(0)
    await observer.watch(0)
    await identity(false, 2)
    await watchStatus(observer.page, false)
    await checkListRecovery(observer.page)
    await checkRefusedClaim(controller.page)
    await identity(false, 2)

    // Both clients saw free control. Keep the second claim in flight until
    // the first client owns the shell, so the real manager rejects it.
    const claim = Promise.withResolvers<void>()
    await observer.page.route(
      '**/open',
      async (route) => {
        await claim.promise
        await route.fallback()
      },
      { times: 1 },
    )
    const [claiming] = await Promise.all([
      observer.page.waitForRequest('**/open'),
      observer.page.locator('#control').click(),
    ])
    assert.equal(claiming.postDataJSON().observe, false)

    // Hold the first screen back. A ready event alone must not enable input.
    const gate = Promise.withResolvers<void>(),
      polled = Promise.withResolvers<void>()
    await controller.page.route('**/next', async (route) => {
      if (route.request().postDataJSON().base === 0) {
        polled.resolve()
        await gate.promise
      }
      await route.fallback()
    })
    try {
      const p = controller.page
      await p.locator('#control').click()
      await bounded(polled.promise, 'No initial poll')
      assert(await p.locator('#end').isDisabled())
      await p.locator('textarea').focus()
      await p.keyboard.press('z')
    } finally {
      gate.resolve()
    }
    const refusal = observer.page.waitForResponse('**/open')
    claim.resolve()
    const refused = await refusal
    assert.equal(refused.status(), 400)
    assert.equal((await refused.json()).message, 'Session already controlled')
    await screen(controller.page, 0)
    await controller.page.unroute('**/next')
    for (let i = 1; i <= transferKeys.length; i++) {
      await watchStatus(observer.page, true)
      await identity(true, 1)
      const key = transferKeys[i - 1]!
      const writes = observer.writes()
      await observer.page.locator('textarea').focus()
      await observer.page.keyboard.press('q')
      await observer.page.setViewportSize({
        width: i % 2 ? 375 + i : 1000 + i,
        height: 720,
      })
      await controller.page.locator('textarea').focus()
      await controller.page.keyboard.press(key)
      await Promise.all([
        screen(controller.page, i, key),
        screen(observer.page, i, key),
      ])
      assert.equal(
        observer.writes(),
        writes,
        'Observer transmitted input or resize',
      )
      // The command history can change the new controller's layout after its
      // initial resize. Only its last requested size may reach the PTY.
      const grid = controller.grid()
      assert.equal(grid.length, 2)
      await observer.page
        .locator('#grid')
        .filter({ hasText: grid.join(' × ') })
        .waitFor()
      assert.deepEqual(await identity(true, 1), controller.grid())
      assert(
        await controller.page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        'Controls overflow',
      )
      const start = performance.now()
      await controller.page.locator('#release').click()
      await observer.take(i)
      await screen(controller.page, i)
      transfers.push(performance.now() - start)
      ;[controller, observer] = [observer, controller]
    }
    // Deliver one key, hide its reply and queue another key before failure.
    // The server received the former. Reconnection must replay neither.
    const delivered = Promise.withResolvers<void>(),
      drop = Promise.withResolvers<void>()
    await controller.page.route('**/send', async (route) => {
      if (
        !route
          .request()
          .postDataJSON()
          .events.some((e: { type: string }) => e.type === 'key')
      )
        return route.fallback()
      const response = await route.fetch()
      await response.dispose()
      delivered.resolve()
      await drop.promise
      await route.abort()
    })
    await controller.page.locator('textarea').focus()
    await controller.page.keyboard.press('y')
    await screen(observer.page, 11, 'y')
    await bounded(delivered.promise, 'Missing send reply')
    await controller.page.keyboard.press('z')
    drop.resolve()
    await controller.page
      .locator('#intro')
      .filter({ hasText: 'will not replay' })
      .waitFor()
    // A follow-up list failure must not obscure the uncertain delivery.
    const warning = controller.page
      .locator('#message')
      .filter({ hasText: 'Last input may already have reached the shell' })
    await warning.waitFor()
    await Promise.all([
      controller.page.waitForResponse(
        (r) => r.url().endsWith('/list') && r.status() === 503,
      ),
      controller.page.route(
        '**/list',
        (route) =>
          route.fulfill({ status: 503, json: { message: 'List unavailable' } }),
        { times: 1 },
      ),
    ])
    await controller.page
      .locator('#sessions')
      .filter({ hasText: 'Session list unavailable' })
      .waitFor()
    assert(await warning.isVisible())
    await controller.page.locator('#sessions button').waitFor()
    assert(await warning.isVisible())
    await controller.page.unroute('**/send')
    await identity(false, 1)
    await controller.watch(11)
    await controller.take(11)
    await watchStatus(observer.page, true)
    await controller.page.locator('textarea').focus()
    await controller.page.keyboard.press('r')
    await screen(observer.page, 12, 'r')
    await controller.page.locator('#release').click()
    await observer.take(12)
    await identity(true, 1)
    await controller.revoke()
    await identity(true, 0)
    await observer.page.locator('textarea').focus()
    await observer.page.keyboard.press('w')
    if (duplicateLastKey) await observer.page.keyboard.press('w')
    await screen(observer.page, 13, 'w')
    await observer.page.locator('#release').click()
    await watchStatus(observer.page, false)
    await identity(false, 1)

    // A previous correct line can stay visible after a duplicate. Drain the
    // browser first, then ask the original shell for its complete sequence.
    const final = Promise.withResolvers<{ count: number; keys: string }>()
    const reader = await manager.open((event) => {
      if (event.type !== 'snapshot') return
      for (const { text } of event.snapshot.visibleLines) {
        const found = /^FINAL-(\d+):(.*)\.$/.exec(text)
        if (found) final.resolve({ count: Number(found[1]), keys: found[2]! })
      }
    }, seed.id)
    let observed
    try {
      assert.equal(reader.pid, seed.pid)
      assert(reader.send({ type: 'input', text: '~' }))
      observed = await bounded(final.promise, 'Missing final key sequence')
    } finally {
      await reader.detach()
    }
    assert.equal(observed.count, expectedKeys.length, 'Unexpected key count')
    assert.equal(observed.keys, expectedKeys, 'Unexpected key sequence')
    if (coverage) {
      const project = join(base, 'controls')
      mkdirSync(project)
      const owner = host.connectProject(
        host.projectBinding(project, { stateRoot: join(base, 'state') }),
        { cleanOnly: true, tasks: true, sessionLimit: 2 },
      )
      close.add(() => owner.close())
      assert(owner.owned && !owner.persistent)
      const gateway = await serveWeb(owner, {
        root: project,
        profile: { mode: 'clean' },
      })
      close.add(gateway.close)
      const { page } = await client(gateway.url, 1130)
      await page.goto(gateway.url).catch(() => {
        throw Error('Loopback navigation failed')
      })
      await exerciseControls(page, owner)
      await coverage.report()
    }
    assert.equal(errors, 0)
    assert.equal(deniedOpens, 2)
    assert.equal(frames, opens)
    const worst = (values: number[]) => Math.round(Math.max(...values))
    console.log(
      JSON.stringify({
        scope: 'loopback',
        transfers: transfers.length,
        fullInitialFrames: frames,
        maxFirstScreenMs: worst(firstScreens),
        maxHandoffMs: worst(transfers),
        pageErrors: errors,
        revoked: true,
        observedKeys: observed.count,
        duplicateKeys: observed.count - new Set(observed.keys).size,
      }),
    )
  } finally {
    await browser.close()
    for (const cleanup of [...close].reverse()) await cleanup()
  }
}

const base = realpathSync(mkdtempSync('/tmp/pt-ho-'))
try {
  const root = join(base, 'demo')
  mkdirSync(root)
  const manager = host.connectProject(
    host.projectBinding(root, { stateRoot: join(base, 'state') }),
    { cleanOnly: true },
  )
  try {
    assert(manager.owned && !manager.persistent)
    await exercise(base, manager, root)
  } finally {
    await manager.close()
  }
} finally {
  rmSync(base, { recursive: true, force: true })
}
