// Consume only the two archives produced in this private rehearsal.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'
import type { Provider } from '../packages/session/src/index.ts'

const pty = createRequire(
  new URL('../packages/sidecar/package.json', import.meta.url),
)('@lydell/node-pty')
async function until(check: () => unknown, label: string) {
  for (let i = 0; i < 400; i++) {
    if (check()) return
    await delay(25)
  }
  throw Error('Timed out waiting for ' + label)
}

export async function exercise(platform: string, sdk: string) {
  const { projectClient } = await import(
    pathToFileURL(join(sdk, 'index.mjs')).href
  )
  const bin = join(platform, 'bin/potty')
  const base = realpathSync(mkdtempSync('/tmp/pt-rc-'))
  const cwd = join(base, 'demo project')
  mkdirSync(cwd)
  const env = {
    HOME: base,
    TMPDIR: base,
    PATH: '/usr/bin:/bin',
    XDG_STATE_HOME: join(base, 'state'),
    LANG: 'C.UTF-8',
    TERM: 'xterm-256color',
  }
  const children: (() => Promise<void>)[] = []
  function start(args: string[]) {
    const child = spawn(bin, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const done = once(child, 'close')
    let output = ''
    child.stdout.on('data', (bytes) => {
      output += bytes
    })
    children.push(async () => {
      if (child.exitCode === null) child.kill()
      await done
    })
    return { read: () => output, done }
  }
  function call(args: string[], expected = 0) {
    const r = spawnSync(bin, args, {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 10000,
    })
    assert.equal(
      r.status,
      expected,
      'Unexpected packaged ' + args[0] + ' outcome',
    )
    return r.stdout.trim()
  }
  try {
    const version = call(['--version'])
    assert.match(version, /^1\.0\.0-rc\.\d+$/)
    const server = start(['serve', '--clean'])
    await until(() => server.read().includes('Serving'), 'clean server')
    const id = call(['new', '--clean', '--name', 'handoff'])
    const info = () => JSON.parse(call(['info', '--json']))
    const { managerId, cleanOnly, sessions } = info()
    assert(cleanOnly && sessions.length === 1 && sessions[0].id === id)
    const pid = sessions[0].pid
    const terminal = pty.spawn(bin, ['attach', id, '--manager', managerId], {
      env,
      cwd,
      cols: 95,
      rows: 24,
    })
    let exited = false
    const done = new Promise((resolve) =>
      terminal.onExit(({ exitCode }: { exitCode: number }) => {
        exited = true
        resolve(exitCode)
      }),
    )
    let screen = ''
    terminal.onData((chunk: string) => {
      screen = (screen + chunk).slice(-65536)
    })
    try {
      await until(() => screen.includes('potty$'), 'CLI prompt')
      terminal.write(
        'stty -echo; v=artifact; printf "\\nCLI-%s-%s!\\n" "$v" "$$"\r',
      )
      await until(
        () => screen.includes('CLI-artifact-' + pid + '!'),
        'CLI variable',
      )
      terminal.write('\x1d')
      assert.equal(
        await Promise.race([done, delay(8000, -1, { ref: false })]),
        0,
      )
    } finally {
      if (!exited) {
        terminal.kill()
        await done
      }
    }
    const web = start([
      'web',
      '--attach-only',
      '--clean',
      '--manager',
      managerId,
      '--session',
      id,
    ])
    const link = () =>
      web.read().match(/http:\/\/127\.0\.0\.1:\d+\/#[A-Za-z0-9_-]{43}/)?.[0]
    await until(link, 'loopback gateway')
    const url = link()
    assert(url)
    const { origin, hash } = new URL(url)
    const client: Provider = projectClient(
      hash.slice(1),
      (path: string, options: RequestInit) =>
        fetch(origin + path, {
          ...options,
          headers: { ...options.headers, origin },
        }),
    )
    const overview = await client.list()
    assert(overview.managerId === managerId && overview.pinnedSessionId === id)
    let latest = '',
      errors = 0,
      chromiumVersion
    const watch = await client.open(
      { sessionId: id, managerId, observe: true },
      (event) => {
        if (event.type === 'snapshot')
          latest = event.snapshot.visibleLines
            .map((line) => line.text)
            .join('\n')
        if (event.type === 'error') errors++
      },
    )
    try {
      await until(
        () => latest.includes('CLI-artifact-' + pid + '!'),
        'SDK snapshot',
      )
      assert.equal(watch.send({ type: 'input', text: 'v=denied\r' }), false)
      assert.equal(watch.send({ type: 'resize', cols: 40, rows: 12 }), false)
      const browser = await chromium.launch({
        executablePath: process.env.CHROME,
        env,
        args: ['--no-proxy-server'],
      })
      try {
        chromiumVersion = browser.version()
        const page = await browser.newPage()
        page.setDefaultTimeout(10000)
        page.on('pageerror', () => errors++)
        await page.goto(url).catch(() => {
          throw Error('Packaged gateway navigation failed')
        })
        await page.locator('#sessions button').click()
        await page.locator('#control').click()
        await page
          .locator('#message')
          .filter({ hasText: 'Connected · /' })
          .waitFor()
        await page.locator('textarea').focus()
        await page.keyboard.insertText('printf "\\nWEB-%s-%s!\\n" "$v" "$$"')
        await page.keyboard.press('Enter')
        await until(
          () => latest.includes('WEB-artifact-' + pid + '!'),
          'browser output in SDK',
        )
        const [session] = info().sessions
        assert(
          session.attached &&
            session.observers === 1 &&
            session.id === id &&
            session.pid === pid,
        )
        await page.locator('#detach').click()
        await page.locator('#message').filter({ hasText: 'Detached' }).waitFor()
      } finally {
        await browser.close()
      }
    } finally {
      await watch.detach()
    }
    assert.equal(errors, 0)
    const receipt = randomUUID()
    const job = call([
      'run',
      '--clean',
      '--capture',
      '--id',
      receipt,
      '--',
      '/bin/sh',
      '-c',
      'printf proof; exit 9',
    ])
    call(['wait', job], 9)
    const { transcript } = JSON.parse(call(['result', job, '--json']))
    assert(transcript.text === 'proof' && !transcript.truncated)
    call(['stop', '--yes'])
    assert.equal((await server.done)[0], 0)
    const result = JSON.parse(call(['status', receipt]))
    assert(
      result.sessionId === job &&
        result.state === 'exited' &&
        result.exitCode === 9,
    )
    assert.deepEqual(JSON.parse(call(['list', '--json'])), [])
    return { version, chromium: chromiumVersion }
  } finally {
    for (const cleanup of children.reverse()) await cleanup()
    rmSync(base, { recursive: true, force: true })
  }
}
