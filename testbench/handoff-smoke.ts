// Two isolated clients, one clean foreground project. No external transport.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, type Page } from 'playwright-core'
import runtime from '../dist/runtime/packages/sidecar/host.cjs'
import { serveWeb } from '../dist/runtime/apps/web/server.mjs'
import type { Manager } from '../packages/sidecar/src/types.ts'

const host = runtime as typeof import('../packages/sidecar/src/host.ts').default

async function exercise(base: string, manager: Manager, root: string) {
  const seed = await manager.open(
    () => {},
    undefined,
    { mode: 'clean' },
    { name: 'handoff' },
  )
  seed.send({
    type: 'input',
    text: 'stty -echo; printf "\\033]133;C\\007\\033]133;D;7\\007"; n=0; printf "\\nS%s-0!\\n" "$$"; while IFS= read -rsn1 key; do printf "\\nS%s-%s!%s\\n" "$$" "$((++n))" "$key"; done\r',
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
    frames = 0
  const firstScreens: number[] = [],
    transfers: number[] = []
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
    const page = await browser.newPage({ viewport: { width, height: 780 } })
    page.setDefaultTimeout(10000)
    const origin = new URL(gateway.url).origin
    await page.route('**/*', (route) =>
      new URL(route.request().url()).origin === origin
        ? route.continue()
        : route.abort(),
    )
    let writes = 0,
      grid: number[] = []
    page.on('pageerror', () => errors++)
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
        opens++
      }
    })
    // Inspect the first delivery of every new channel, keeping no wire data.
    page.on('response', (res) => {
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
    await controller.page.locator('#control').click()
    await Promise.race([
      polled.promise,
      delay(8000, undefined, { ref: false }).then(() => {
        throw Error('No initial poll')
      }),
    ])
    try {
      const p = controller.page
      assert(await p.locator('#end').isDisabled())
      await p.locator('textarea').focus()
      await p.keyboard.press('z')
    } finally {
      gate.resolve()
    }
    await screen(controller.page, 0)
    await controller.page.unroute('**/next')
    for (let i = 1; i <= 10; i++) {
      await identity(true, 1)
      // Exercise the state where the waiting tab has already seen a controller.
      if (i === 1) await observer.page.locator('#control:disabled').waitFor()
      const writes = observer.writes()
      await observer.page.locator('textarea').focus()
      await observer.page.keyboard.press('q')
      await observer.page.setViewportSize({
        width: i % 2 ? 375 + i : 1000 + i,
        height: 720,
      })
      await controller.page.locator('textarea').focus()
      await controller.page.keyboard.press('x')
      await Promise.all([
        screen(controller.page, i, 'x'),
        screen(observer.page, i, 'x'),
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
    await Promise.race([
      delivered.promise,
      delay(8000, undefined, { ref: false }).then(() => {
        throw Error('Missing send reply')
      }),
    ])
    await controller.page.keyboard.press('z')
    drop.resolve()
    await controller.page
      .locator('#intro')
      .filter({ hasText: 'will not replay' })
      .waitFor()
    await controller.page.unroute('**/send')
    await identity(false, 1)
    await controller.watch(11)
    await controller.take(11)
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
    await screen(observer.page, 13, 'w')
    assert.equal(errors, 0)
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
        duplicateKeys: 0,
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
