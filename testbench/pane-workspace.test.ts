import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { request, call } from './pane-fixture.ts'
import { openPanes as runtime } from '../dist/runtime/packages/sidecar/pane-workspace.mjs'
import type {
  PaneLayout,
  PaneWorkspace,
} from '../packages/sidecar/src/pane-workspace.ts'
const openPanes =
  runtime as typeof import('../packages/sidecar/src/pane-workspace.ts').openPanes
const cli = fileURLToPath(
  new URL('../dist/runtime/apps/cli/potty.mjs', import.meta.url),
)

// Include the test-owned CLI child in Node's coverage report. Keep the rest
// of the caller's environment out of these synthetic terminals.
const coverage = process.env.NODE_V8_COVERAGE
  ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE }
  : {}

async function until(test: () => boolean) {
  // A busy CI runner can take seconds to start a pane.
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (test()) return
    await delay(15)
  }
  assert.fail('Timed out waiting for a synthetic pane')
}
function fixture(t: TestContext) {
  const root = realpathSync(mkdtempSync('/tmp/pt-panes-'))
  const opened: PaneWorkspace[] = []
  // Node runs these hooks in order and skips the rest after a failure. Stop
  // the panes before deleting files that their programs may still write.
  t.after(async () => {
    for (const workspace of opened) await workspace.close()
    rmSync(root, { recursive: true, force: true })
  })
  const open: typeof openPanes = async (options, render) => {
    const workspace = await openPanes(options, render)
    opened.push(workspace)
    return workspace
  }
  const folder = join(root, 'part')
  mkdirSync(folder)
  const script = (name: string, body: string) => {
    const target = join(root, name)
    writeFileSync(
      target,
      '#!/bin/sh\nset -eu\n' +
        'printf "%s" "$TERMINAL_BROWSER_TERMINAL_SOCKET" > ' +
        join(root, name + '.socket') +
        '\n' +
        body,
      { mode: 0o700 },
    )
    return target
  }
  const browser = script(
    'terminal-browser',
    'printf "%s\\n" "$PWD" "$@" > ' +
      join(root, 'launched') +
      "\nprintf '%s' '\x1b_Ga=T,i=7,q=2,f=32,s=1,v=1,c=1,r=1,C=1;/wAA/w==\x1b\\\x1b]52;c;VEST\x07'" +
      '\nprintf "BROWSER_READY\\n"\nread -r end\nprintf "%s" "$end" > ' +
      join(root, 'browser-input') +
      '\n',
  )
  const agent = script(
    'agent',
    'stty raw -echo\nprintf "AGENT\\r\\n"\ndd bs=1 count=6 2>/dev/null | od -An -tx1 | tr -d " \\n" > ' +
      join(root, 'keys') +
      '\nprintf "DELIVERED"\nexec sleep 12\n',
  )
  const socket = (name: string) =>
    readFileSync(join(root, name + '.socket'), 'utf8')
  return { root, folder, browser, agent, socket, script, open }
}

test('pane scripting has a dedicated local CLI and cannot opt in via another command', (t) => {
  const { root, browser } = fixture(t)
  function run(...args: string[]) {
    return spawnSync(process.execPath, [cli, ...args], {
      cwd: root,
      env: { ...coverage, HOME: root, PATH: '/usr/bin:/bin' },
      encoding: 'utf8',
      timeout: 3000,
    })
  }
  const help = run('panes', '--help')
  assert.equal(help.status, 0)
  assert.match(help.stdout, /--terminal-browser/)
  assert.match(help.stdout, /--kitty/)
  for (const args of [
    ['panes'],
    ['panes', '--terminal-browser', browser, '--allow-input'],
    ['panes', '--terminal-browser', browser, '--obsidian'],
    ['panes', '--terminal-browser', browser, '--port', '8888'],
    ['web', '--terminal-browser', browser],
    ['desktop', '--terminal-browser', browser],
    ['--kitty'],
    ['panes', '--kitty'],
  ])
    assert.equal(run(...args).status, 1)
  assert.equal(existsSync(join(root, 'launched')), false)
})

test(
  'the native CLI renders two distinct panes, switches input and ends its own PTYs',
  { timeout: 14000 },
  async (t) => {
    const { root, browser, socket } = fixture(t)
    const native = createRequire(
      import.meta.resolve('../packages/sidecar/package.json'),
    )('@lydell/node-pty')
    const shell = native.spawn(
      process.execPath,
      [cli, 'panes', '--project', root, '--terminal-browser', browser],
      {
        cwd: root,
        cols: 108,
        rows: 30,
        env: {
          ...coverage,
          HOME: root,
          TMPDIR: root,
          PATH: '/usr/bin:/bin',
          TERM: 'xterm-256color',
          LANG: 'C.UTF-8',
        },
      },
    )
    const exited = Promise.withResolvers<number>()
    let running = true,
      output = ''
    shell.onExit(({ exitCode }: { exitCode: number }) => {
      running = false
      exited.resolve(exitCode)
    })
    shell.onData((data: string) => {
      output = (output + data).slice(-65536)
    })
    t.after(() => {
      if (running) shell.kill()
    })
    const visible = (text: string) =>
      output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').includes(text)
    await until(() => visible('potty$'))
    shell.write(
      'printf "%s" "$TERMINAL_BROWSER_TERMINAL_SOCKET" > shell.socket\r',
    )
    await until(
      () =>
        existsSync(join(root, 'shell.socket')) && socket('shell').length > 0,
    )
    const primary = socket('shell')
    const rpc = (method: string, params: object) =>
      call(primary, request(method, params, root))
    const { pane: from } = await rpc('getCurrentPane', { tty: null, cwd: root })
    await rpc('split', {
      from,
      direction: 'left',
      size: null,
      command: [browser, 'open', '--split-dir=left'],
      tty: null,
    })
    await until(
      () => visible('BROWSER_READY') && visible('Images hidden | use --kitty'),
    )
    assert.doesNotMatch(output, /\x1b_G|\x1b\]52;/)
    assert.ok(visible('Active: Browser'))
    output = ''
    shell.write('\x1c')
    await until(() => visible('Active: Shell'))
    shell.write('printf "SWITCH%s\\n" ED\r')
    await until(() => visible('SWITCHED'))
    output = ''
    shell.write('\x1ctar')
    await until(() => visible('Active: Browser') && visible('tar'))
    shell.resize(64, 18)
    shell.write('\x1b[200~get\x1b[201~\r')
    await until(() => existsSync(join(root, 'browser-input')))
    assert.equal(readFileSync(join(root, 'browser-input'), 'utf8'), 'target')
    shell.write('\x1d')
    assert.equal(await exited.promise, 0)
    assert.equal(existsSync(dirname(primary)), false)
  },
)

test(
  'only --kitty paints fresh, quiet, owned images and frees them before exiting the alternate screen',
  { timeout: 10000 },
  async (t) => {
    const { root, browser } = fixture(t)
    const native = createRequire(
      import.meta.resolve('../packages/sidecar/package.json'),
    )('@lydell/node-pty')
    const child = native.spawn(
      process.execPath,
      [
        cli,
        'panes',
        '--kitty',
        '--project',
        root,
        '--terminal-browser',
        browser,
        '--',
        browser,
      ],
      {
        cwd: root,
        cols: 68,
        rows: 18,
        env: {
          ...coverage,
          HOME: root,
          TMPDIR: root,
          PATH: '/usr/bin:/bin',
          TERM: 'xterm-256color',
          LANG: 'C.UTF-8',
        },
      },
    )
    let output = '',
      done = false
    child.onData((data: string) => {
      output = (output + data).slice(-65536)
    })
    const exited = Promise.withResolvers<number>()
    child.onExit(({ exitCode }: { exitCode: number }) => {
      done = true
      exited.resolve(exitCode)
    })
    t.after(() => {
      if (!done) child.kill()
    })
    const sent = () => output.match(/\x1b_Ga=T,[^;]*?i=(\d+),/)?.[1]
    await until(() => done || !!sent())
    const id = sent()
    assert.ok(id)
    assert.notEqual(id, '7')
    assert.doesNotMatch(output, /\x1b\]52;|\x1b\[2J|Images hidden/)
    child.write('\x1d')
    assert.equal(await exited.promise, 0)
    const remove = output.lastIndexOf('a=d,d=I,i=' + id + ',q=2')
    assert.ok(remove > output.lastIndexOf('a=T,'))
    assert.ok(remove < output.lastIndexOf('\x1b[?1049l'))
  },
)

test(
  'a late Linux PTY is discovered from the child, never the incoming split request',
  { skip: process.platform !== 'linux' },
  async (t) => {
    // Reproduce the worker reporting a PID before the child has attached fd 0.
    const lookup = fs.readlinkSync
    let attached = false
    const stub = t.mock.method(fs, 'readlinkSync', ((path, ...args) => {
      if (!attached && /^\/proc\/\d+\/fd\/0$/.test(String(path)))
        return 'pipe:[123]'
      return Reflect.apply(lookup, fs, [path, ...args])
    }) as typeof fs.readlinkSync)
    syncBuiltinESMExports()
    t.after(() => {
      stub.mock.restore()
      syncBuiltinESMExports()
    })
    const { root, browser, socket, script, open } = fixture(t)
    const agent = script('late', 'tty >actual.tty\nread -r end\n')
    await open({ root, browser, agent: [agent] }, () => {})
    const ttyFile = join(root, 'actual.tty')
    await until(
      () => existsSync(ttyFile) && readFileSync(ttyFile, 'utf8').length > 0,
    )
    const tty = readFileSync(ttyFile, 'utf8').trim()
    assert.match(tty, /^\/dev\/pts\/\d+$/)
    const rpc = (method: string, params: object) =>
      call(socket('late'), request(method, params, root))
    const { pane: from } = await rpc('getCurrentPane', { tty: null, cwd: root })
    const split = (tty: string) => ({
      from,
      direction: 'right',
      size: null,
      tty,
      command: [browser, 'open', '--split-dir=right', '--parent-tty=' + tty],
    })
    assert.equal((await rpc('listPanes', { tty })).panes[0].tty, null)
    await assert.rejects(rpc('split', split(tty)), /approved/)
    assert.equal(existsSync(join(root, 'launched')), false)
    attached = true
    assert.equal((await rpc('listPanes', { tty: null })).panes[0].tty, tty)
    attached = false
    await assert.rejects(rpc('split', split(tty + '0')), /approved/)
    await rpc('split', split(tty))
    assert.equal((await rpc('listPanes', { tty: null })).panes[0].tty, tty)
  },
)

test('two explicitly trusted processes split, exchange ordered input, focus and lose their endpoints on close', async (t) => {
  const { root, folder, browser, agent, socket, open } = fixture(t)
  let view: PaneLayout | undefined
  const workspace = await open(
    { root, browser, agent: [agent, 'private argument'], allowInput: true },
    (frame) => {
      view = frame
    },
  )
  const displayed = (text: string) =>
    view?.panes.some((p) =>
      p.snapshot?.visibleLines.some((l) => l.text.includes(text)),
    ) === true
  await until(() => displayed('AGENT'))
  const primary = socket('agent')
  const rpc = (method: string, params: object, path = primary) =>
    call(path, request(method, params, folder))
  const hello = await rpc('hello', { protocol: 1 })
  assert.equal(hello.name, 'potty')
  assert.deepEqual(hello.methods.sort(), [
    'focusPane',
    'getCurrentPane',
    'listPanes',
    'neighbor',
    'pasteKey',
    'sendText',
    'split',
  ])
  const { pane: from } = await rpc('getCurrentPane', { tty: null, cwd: folder })
  assert.equal(view!.focused, from.id)
  const [detail] = (await rpc('listPanes', { tty: null })).panes
  assert.deepEqual(detail, { ...from, command: 'agent', tty: detail.tty })
  if (process.platform === 'linux')
    assert.match(detail.tty, /^\/dev\/pts\/\d+$/)
  const command = [browser, 'open', '--split-dir=right']
  if (detail.tty) command.push('--parent-tty=' + detail.tty)
  const split = {
    direction: 'right',
    from,
    command,
    tty: detail.tty,
    size: 0.4,
  }
  const pair = await Promise.allSettled([
    rpc('split', split),
    rpc('split', split),
  ])
  assert.equal(pair.filter((v) => v.status === 'fulfilled').length, 1)
  await until(() => displayed('BROWSER_READY'))
  assert.deepEqual(
    readFileSync(join(root, 'launched'), 'utf8').trim().split('\n'),
    [folder, ...command.slice(1)],
  )
  assert.equal(view!.size, 0.4)
  assert.equal(view!.direction, 'right')
  assert.equal(view!.panes.length, 2)
  const other = socket('terminal-browser')
  assert.notEqual(other, primary)
  const { pane: browserPane } = await rpc(
    'getCurrentPane',
    { tty: null, cwd: root },
    other,
  )
  assert.equal(view!.focused, browserPane.id)
  assert.notEqual(browserPane.id, from.id)
  assert.equal(browserPane.tab, from.tab)
  // The browser can ask about its parent TTY for discovery. This must not
  // give its endpoint permission to split as the parent.
  if (detail.tty)
    assert.deepEqual(
      await rpc('getCurrentPane', { tty: detail.tty, cwd: folder }, other),
      { pane: from },
    )
  assert.ok(
    !(await rpc('hello', { protocol: 1 }, other)).methods.includes('split'),
  )
  assert.deepEqual(await rpc('neighbor', { from, direction: 'right' }), {
    pane: browserPane,
  })
  assert.deepEqual(
    await rpc('neighbor', { from: browserPane, direction: 'left' }, other),
    { pane: from },
  )
  assert.deepEqual(await rpc('neighbor', { from, direction: 'up' }), {
    pane: null,
  })
  await assert.rejects(rpc('focusPane', { pane: 'detached' }))
  await assert.rejects(rpc('sendText', { pane: browserPane.id, text: 'no' }))
  await assert.rejects(rpc('pasteKey', { pane: browserPane.id }))
  await assert.rejects(rpc('split', split))
  await rpc('focusPane', { pane: from.id }, other)
  assert.equal(view!.focused, from.id)
  assert.deepEqual(
    await rpc('sendText', { pane: from.id, text: 'x界' }, other),
    {},
  )
  assert.deepEqual(await rpc('pasteKey', { pane: from.id }, other), {})
  assert.equal(workspace.send(from.id, { type: 'input', text: '!' }), true)
  await until(() => displayed('DELIVERED'))
  assert.equal(readFileSync(join(root, 'keys'), 'utf8'), '78e7958c1621')
  workspace.send(browserPane.id, { type: 'input', text: '\r' })
  await until(() => view?.panes.length === 1 && !existsSync(other))
  assert.equal(view!.focused, from.id)
  await workspace.close()
  assert.equal(existsSync(dirname(primary)), false)
  assert.equal(workspace.send(from.id, { type: 'input', text: 'late' }), false)
  await assert.rejects(rpc('listPanes', { tty: null }))
})

test('an inherited socket cannot launch arbitrary commands, escape the project or grant itself input', async (t) => {
  const { root, browser, agent, socket, open } = fixture(t)
  // env interprets every argument containing '=' before the program as a
  // variable assignment. A path like this must never shift argv[1] into argv[0].
  const ambiguous = join(root, 'tool=name')
  symlinkSync(agent, ambiguous)
  await assert.rejects(
    openPanes({ root, browser, agent: [ambiguous, '/bin/true'] }, () => {}),
    /agent/i,
  )
  await assert.rejects(
    openPanes({ root, browser, agent: [join(root, 'missing')] }, () => {}),
    /agent/i,
  )
  await assert.rejects(
    openPanes({ root, browser, allowInput: true }, () => {}),
    /explicit/i,
  )
  await open({ root, browser, agent: [agent] }, () => {})
  await until(() => existsSync(join(root, 'agent.socket')))
  const rpc = (method: string, params: object, cwd = root) =>
    call(socket('agent'), request(method, params, cwd))
  const hello = await rpc('hello', { protocol: 1 })
  assert.ok(
    !hello.methods.includes('sendText') && !hello.methods.includes('pasteKey'),
  )
  const { pane: from } = await rpc('getCurrentPane', { tty: null, cwd: root })
  await assert.rejects(rpc('sendText', { pane: from.id, text: 'inject' }))
  await assert.rejects(rpc('pasteKey', { pane: from.id }))
  const split = {
    direction: 'up',
    from,
    command: [browser, 'open', '--split-dir=up'],
    tty: null,
    size: null,
  }
  const alias = join(root, 'alias')
  symlinkSync('/tmp', alias)
  for (const cwd of ['/tmp', root + '/../', alias])
    await assert.rejects(rpc('split', split, cwd))
  for (const bad of [
    { from: { ...from, tab: 'other' } },
    { command: ['/bin/true'] },
    { command: [agent, 'open'] },
    { command: [browser, 'open', '--ssh=no'] },
    { command: [browser, 'open', '--split-dir=down'] },
    {
      command: [
        browser,
        'open',
        '--split-dir=up',
        '--parent-tty=/dev/pts/99999',
      ],
    },
    { command: [browser, 'open', 'extra; text'] },
  ])
    await assert.rejects(rpc('split', { ...split, ...bad }))
  assert.equal(existsSync(join(root, 'launched')), false)
  assert.equal((await rpc('listPanes', { tty: null })).panes.length, 1)
  writeFileSync(browser, '#!/bin/sh\nexit 1\n')
  await assert.rejects(rpc('split', split), /approved/)
})
