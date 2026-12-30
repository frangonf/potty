// Build outside the workspace. The only Potty code the consumer gets is packed.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, sep } from 'node:path'
import { buildSync } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { repo } from '../packaging/portable.mjs'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'potty-sdk-shell-')))
const env = {
  HOME: root,
  TMPDIR: root,
  PATH: process.env.PATH,
  LANG: 'C.UTF-8',
}

function prepare() {
  assert.ok(!root.startsWith(realpathSync(repo) + sep))
  execFileSync(
    'pnpm',
    [
      '--filter',
      '@potty/session',
      '--filter',
      '@potty/react',
      'pack',
      '--pack-destination',
      root,
    ],
    { cwd: repo, env: { ...env, npm_config_offline: 'true' } },
  )
  const modules = join(root, 'node_modules')
  function install(name: string) {
    const file = readdirSync(root).find(
      (file) => file.startsWith('potty-' + name + '-') && file.endsWith('.tgz'),
    )
    assert.ok(file)
    const dest = join(modules, '@potty', name)
    mkdirSync(dest, { recursive: true })
    execFileSync(
      'tar',
      ['-xzf', join(root, file), '--strip-components=1', '-C', dest],
      { env },
    )
  }
  install('session')
  // Bundle the host entry before React is even installed in this project.
  const host = buildSync({
    absWorkingDir: root,
    stdin: {
      contents: "export {hostWorkspace, openTerminal} from '@potty/session'",
      resolveDir: root,
    },
    bundle: true,
    platform: 'browser',
    format: 'esm',
    write: false,
    metafile: true,
  })
  assert.deepEqual(Object.keys(host.metafile.inputs).sort(), [
    '<stdin>',
    'node_modules/@potty/session/dist/index.mjs',
  ])
  assert.doesNotMatch(
    host.outputFiles[0]!.text,
    /new Worker\(|worker\.mjs|\.wasm/,
  )
  install('react')

  // Copy the locked dependencies from the existing offline install. No symlinks
  // back to the monorepo or registry resolution in the consumer.
  const resolve = createRequire(join(repo, 'package.json')).resolve
  for (const name of [
    'react',
    'react-dom',
    '@types/react',
    '@types/react-dom',
  ]) {
    const manifest = resolve(name + '/package.json')
    cpSync(dirname(manifest), join(modules, name), { recursive: true })
    const { dependencies } = JSON.parse(readFileSync(manifest, 'utf8'))
    for (const dep of Object.keys(dependencies ?? {})) {
      assert.ok(dep === 'scheduler' || dep === 'csstype')
      const source = createRequire(manifest).resolve(dep + '/package.json')
      cpSync(dirname(source), join(modules, dep), { recursive: true })
    }
  }
  for (const file of ['app.tsx', 'build.mjs', 'index.html'])
    cpSync(join(repo, 'examples/sdk-shell', file), join(root, file))
  execFileSync(process.execPath, ['build.mjs'], {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...env,
      PATH: join(repo, 'node_modules/.bin') + delimiter + env.PATH,
    },
  })
  const meta = JSON.parse(readFileSync(join(root, 'inputs.json'), 'utf8'))
  for (const file of Object.keys(meta.inputs))
    assert.ok(
      realpathSync(join(root, file)).startsWith(root + sep),
      'External consumer input: ' + file,
    )
  console.log(
    'Isolated SDK archives, host-only bundle and strict React consumer passed',
  )
}

async function exercise(browser: Browser, width: number) {
  const origin = 'https://shell.invalid'
  const files = new Map([
    ['/', 'text/html'],
    ['/app.mjs', 'text/javascript'],
    ['/potty/worker.mjs', 'text/javascript'],
    ['/potty/ghostty.wasm', 'application/wasm'],
    ['/potty/unkernel.wasm', 'application/wasm'],
  ])
  const errors: string[] = []
  const requests = new Set<string>()
  const viewport = { width, height: 800 }
  const page = await browser.newPage({
    viewport,
    isMobile: width < 600,
    hasTouch: width < 600,
    serviceWorkers: 'block',
  })
  page.setDefaultTimeout(25000)
  let workers = 0
  page.on('worker', () => workers++)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.context().routeWebSocket('**/*', (socket) => {
    errors.push('Unexpected WebSocket')
    return socket.close()
  })
  await page.context().route('**/*', (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const contentType = files.get(url.pathname)
    if (
      url.origin !== origin ||
      url.username ||
      url.password ||
      request.method() !== 'GET' ||
      !contentType ||
      url.search
    ) {
      errors.push('Unexpected request ' + url.origin + url.pathname)
      return route.abort()
    }
    requests.add(url.pathname)
    return route.fulfill({
      path: join(
        root,
        'dist',
        url.pathname === '/' ? 'index.html' : url.pathname,
      ),
      contentType,
    })
  })
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const grid = page.getByRole('grid')
  const panel = page.locator('.potty-terminal')
  const keys = page.getByLabel('Program input')
  const result = page.locator('#result')
  const output = page.locator('#output')
  const notice = page.locator('#notice')
  let previous: string | null = null
  async function start(script: string) {
    await page.getByLabel('Command', { exact: true }).fill(script)
    await button('Run').click()
  }
  async function completed(outcome: string, exit?: number | null) {
    await page.waitForFunction((id) => {
      const current = document.querySelector<HTMLElement>('#result')?.dataset.id
      return (
        (current && current !== id) || document.querySelector('[role=alert]')
      )
    }, previous)
    assert.deepEqual(await page.getByRole('alert').allTextContents(), [])
    const data = await result.evaluate((el) => ({ ...el.dataset }))
    assert.ok(data.id)
    assert.equal(data.id, data.started)
    assert.equal(data.id, data.completed)
    assert.equal(data.outcome, outcome)
    if (exit !== undefined) assert.equal(data.exit, String(exit ?? ''))
    assert.ok(Number(data.duration) >= 0)
    previous = data.id
    return data
  }
  async function resize(size: typeof viewport) {
    const old = await grid.getAttribute('aria-rowcount')
    await page.setViewportSize(size)
    await page.waitForFunction((old) => {
      const rows = document
        .querySelector('[role=grid]')
        ?.getAttribute('aria-rowcount')
      return rows && rows !== old
    }, old)
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    )
  }

  await page.goto(origin)
  assert.equal(workers, 0)
  assert.deepEqual(requests, new Set(['/', '/app.mjs']))
  await button('Start shell').click()
  await grid.or(page.getByRole('alert')).waitFor()
  assert.deepEqual(await page.getByRole('alert').allTextContents(), [])
  const session = await page.locator('#terminal').getAttribute('data-session')
  assert.ok(session)
  assert.equal(page.workers().length, 1)

  const capture = page.getByLabel('Capture PTY text')
  assert.equal(await capture.isChecked(), false)
  await start('echo uncaptured')
  assert.equal((await completed('succeeded', 0)).reason, 'disabled')
  assert.equal(await output.count(), 0)
  await capture.check()
  await start('cd /tmp\ntree=cedar\necho PID-$$')
  const first = await completed('succeeded', 0)
  assert.equal(first.cwd, '/tmp')
  assert.equal(first.kind, 'text')
  assert.equal(first.truncated, 'false')
  assert.equal(first.scope, 'pty')
  const pid = /^PID-(\d+)\n$/.exec((await output.textContent())!)?.[1]
  assert.ok(pid)
  await start('echo "$tree"\ncat <<\'EOF\'\n$tree 🚀\nEOF\npwd')
  await completed('succeeded', 0)
  assert.equal(await output.textContent(), 'cedar\n$tree 🚀\n/tmp\n')
  await start("printf '\\033[1m界\\033[0m\\033[4CSAFE\\033[8mMASK\\033[0m\\n'")
  assert.equal((await completed('succeeded', 0)).reason, 'nonlinear')
  const wide = grid.locator('[aria-colspan="2"]', { hasText: '界' })
  await wide.waitFor()
  assert.equal(await wide.evaluate((el) => el.style.fontWeight), 'bold')
  assert.match((await grid.textContent())!, /界    SAFE/)
  assert.doesNotMatch((await grid.textContent())!, /MASK/)
  assert.equal(await grid.locator('i').count(), 1)
  await start('false')
  await completed('failed', 1)
  await start('echo "$?"')
  await completed('succeeded', 0)
  assert.equal(await output.textContent(), '1\n')
  await start("printf 'WAIT%s\\n' ING; sleep 40")
  await grid.filter({ hasText: 'WAITING' }).waitFor()
  await keys.evaluate((field) => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', '界'.repeat(6000))
    field.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData,
        bubbles: true,
        cancelable: true,
      }),
    )
  })
  await notice.filter({ hasText: 'Paste too large' }).waitFor({ timeout: 3000 })
  await keys.evaluate((element) => {
    const field = element as HTMLTextAreaElement
    field.value = 'uncommitted'
    field.dispatchEvent(
      new InputEvent('input', { bubbles: true, isComposing: true }),
    )
  })
  assert.equal(await keys.inputValue(), 'uncommitted')
  await button('Ctrl+C').click()
  await completed('interrupted', 130)

  await start('top')
  await grid.filter({ hasText: /Load average/i }).waitFor()
  assert.equal(await keys.inputValue(), '')
  await resize({ width: width > 600 ? 860 : 410, height: 640 })
  await button('Potty panel').click()
  await panel
    .locator('pre')
    .filter({ hasText: /Load average/i })
    .waitFor({ state: 'attached' })
  assert.equal(await grid.count(), 0)
  const panelInput = page.getByLabel('Potty terminal input')
  // A clipboard permission prompt can outlive the command that requested it.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        readText: () =>
          new Promise<string>((resolve) => {
            document.addEventListener('test-paste', () => resolve('stale'), {
              once: true,
            })
          }),
      },
    })
  })
  await panelInput.press('Shift+Insert')
  await panelInput.press('q')
  assert.equal((await completed('succeeded', 0)).reason, 'nonlinear')
  // Idle PTY input cannot leak into the next command.
  await panelInput.press('x')
  await notice.filter({ hasText: 'Input refused' }).waitFor()
  await start('echo READY-FOR-INPUT; read -r answer; test "$answer" = fresh')
  await panel
    .locator('pre')
    .filter({ hasText: 'READY-FOR-INPUT' })
    .waitFor({ state: 'attached' })
  await page.evaluate(() => document.dispatchEvent(new Event('test-paste')))
  await panel
    .getByRole('status')
    .filter({ hasText: 'Paste discarded' })
    .waitFor({ timeout: 3500 })
  await panelInput.pressSequentially('fresh')
  await panelInput.press('Enter')
  await completed('succeeded', 0)
  await button('Custom grid').click()
  await grid.waitFor()
  assert.equal(await panel.count(), 0)

  // The headless consumer supplies grid coordinates and focus, while the
  // worker encodes them using the program's selected terminal modes.
  await start(
    [
      'tty_state=$(stty -g)',
      'stty raw -echo',
      "printf '\\033[?1004h\\033[?1000h\\033[?1006h\\r\\nTRACKING'",
      'report=$(dd bs=1 count=12 2>/dev/null)',
      'stty "$tty_state"',
      "printf '\\033[?1000l\\033[?1006l\\033[?1004l\\n'",
      'test "$report" = "$(printf \'\\033[I\\033[<0;3;2M\')"',
    ].join('\n'),
  )
  await grid.filter({ hasText: 'TRACKING' }).waitFor()
  await keys.focus()
  const cell = await page.locator('.measure').boundingBox()
  assert.ok(cell)
  await grid.click({ position: { x: cell.width * 2.5, y: cell.height * 1.5 } })
  await completed('succeeded', 0)

  await start('sh -i')
  await grid.filter({ hasText: '/tmp #' }).waitFor()
  await keys.pressSequentially('echo inner-$PPID')
  await keys.press('Enter')
  await grid.filter({ hasText: 'inner-' + pid }).waitFor()
  await keys.press('Control+d')
  await completed('succeeded', 0)

  await start('vi /tmp/entry')
  await grid
    .and(page.locator('[data-screen="alternate"]'))
    .filter({ hasText: '/tmp/entry' })
    .waitFor()
  await keys.press('i')
  await keys.pressSequentially('saved-in-vi')
  await grid.filter({ hasText: 'saved-in-vi' }).waitFor()
  await resize(viewport)
  await grid.filter({ hasText: 'I /tmp/entry' }).waitFor()
  await keys.press('Escape')
  // BusyBox waits for the rest of an escape sequence before leaving insert mode.
  await grid.filter({ hasText: '- /tmp/entry' }).waitFor()
  await keys.pressSequentially(':wq')
  await keys.press('Enter')
  assert.equal((await completed('succeeded', 0)).reason, 'nonlinear')
  await grid.and(page.locator('[data-screen="primary"]')).waitFor()
  await start('echo "$tree-$$"; cat entry')
  assert.equal((await completed('succeeded', 0)).cwd, '/tmp')
  assert.equal(await output.textContent(), 'cedar-' + pid + '\nsaved-in-vi\n')
  assert.equal(
    await page.locator('#terminal').getAttribute('data-session'),
    session,
  )
  await start('echo DROP-THIS; seq 1 15000; echo TAIL-END')
  assert.equal((await completed('succeeded', 0)).truncated, 'true')
  const tail = await output.textContent()
  const expected =
    Array.from({ length: 15000 }, (_, i) => i + 1 + '\n').join('') +
    'TAIL-END\n'
  assert.ok(
    tail === expected.slice(-65536),
    'Expected the exact PTY output tail',
  )

  // A grandchild can keep the PTY open past its originating command.
  for (const command of [
    "sh -c '(sleep 1; echo earlier) &'",
    'sleep 1; echo later',
  ]) {
    await start(command)
    const data = await completed('succeeded', 0)
    assert.equal(data.kind, 'unavailable')
    assert.equal(data.reason, 'ambiguous')
    assert.equal(await output.count(), 0)
  }

  const [, exit] = await Promise.all([
    page.workers()[0]!.waitForEvent('close', { timeout: 10000 }),
    start('exit 7').then(() => completed('unknown', null)),
  ])
  assert.equal(exit.reason, 'unknown')
  assert.ok(await button('Run').isDisabled())
  await button('Stop shell').click()
  await button('Start shell').waitFor()
  assert.equal(workers, 1)
  assert.equal(page.workers().length, 0)

  // An explicit stop also releases a live worker, without an exit command.
  await button('Start shell').click()
  await grid.waitFor()
  assert.notEqual(
    await page.locator('#terminal').getAttribute('data-session'),
    session,
  )
  await start('test ! -e /tmp/entry')
  await completed('succeeded', 0)
  await button('Potty panel').click()
  await start("printf 'KEY%s\\n' WAIT; sleep 40")
  await panel
    .locator('pre')
    .filter({ hasText: 'KEYWAIT' })
    .waitFor({ state: 'attached' })
  await panelInput.press('Control+c')
  await completed('interrupted', 130)
  await Promise.all([
    page.workers()[0]!.waitForEvent('close', { timeout: 10000 }),
    button('Stop shell').click(),
  ])
  await button('Start shell').waitFor()
  assert.equal(workers, 2)
  assert.equal(page.workers().length, 0)
  assert.deepEqual(requests, new Set(files.keys()))
  assert.deepEqual(errors, [])
  await page.close()
  console.log(
    'Verified the shared offline shell and a fresh restart at width',
    width,
  )
}

let browser
try {
  prepare()
  if (!process.argv.includes('--build-only')) {
    browser = await chromium.launch({
      executablePath: process.env.CHROME,
      env: { ...env, PATH: '/usr/bin:/bin' },
      args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND'],
    })
    for (const width of [1280, 360]) await exercise(browser, width)
  }
} finally {
  await browser?.close()
  rmSync(root, { recursive: true, force: true })
}
