import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import runtime from '../dist/runtime/packages/sidecar/host.cjs'
import { serveWeb, validateGateway } from '../dist/runtime/apps/web/server.mjs'
import { hostWorkspace } from '../dist/runtime/packages/session/index.mjs'
import type { Workspace } from '../packages/session/src/index.ts'
import type { Manager } from '../packages/sidecar/src/types.ts'

const host = runtime as typeof import('../packages/sidecar/src/host.ts').default
const pty = createRequire(
  new URL('../packages/sidecar/package.json', import.meta.url),
)('@lydell/node-pty')
const cli = fileURLToPath(
  new URL('../dist/runtime/apps/cli/potty.mjs', import.meta.url),
)
const ttyUrl = pathToFileURL(
  fileURLToPath(new URL('../dist/runtime/apps/cli/tty.mjs', import.meta.url)),
).href

function tempProject(t: TestContext) {
  const base = realpathSync(mkdtempSync('/tmp/pa-'))
  const root = join(base, 'project')
  mkdirSync(root)
  const stateRoot = join(base, 'state')
  const binding = host.projectBinding(root, { stateRoot })
  const handles: Manager[] = []
  t.after(async () => {
    for (const handle of handles.reverse()) await handle.close()
    rmSync(base, { recursive: true, force: true })
  })
  function connect(existingOnly = false, runId?: string) {
    const manager = host.connectProject(binding, {
      cleanOnly: true,
      existingOnly,
      runId,
    })
    assert.ok(manager)
    handles.push(manager)
    return manager
  }
  return { base, root, stateRoot, binding, connect }
}

async function postJson(link: string, path: string, data: object) {
  const { origin, hash } = new URL(link)
  const response = await fetch(origin + path, {
    method: 'POST',
    headers: {
      origin,
      authorization: 'Bearer ' + hash.slice(1),
      'content-type': 'application/json',
    },
    body: JSON.stringify(data),
  })
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
  }
}

test('attach-only gateway exposes execution identity, pins session and managerId, and refuses spawns', async (t) => {
  assert.throws(
    () => validateGateway({ attachOnly: true, allowTasks: true }),
    /cannot launch tasks/i,
  )
  assert.throws(
    () => validateGateway({ sessionId: 'not-a-uuid' }),
    /Invalid session ID/,
  )

  const { root, connect } = tempProject(t)
  const manager = connect()
  const one = await manager.open(
    () => {},
    undefined,
    { mode: 'clean' },
    {
      name: 'primary',
    },
  )
  await one.detach()
  const two = await manager.open(
    () => {},
    undefined,
    { mode: 'clean' },
    {
      name: 'other',
    },
  )
  await two.detach()

  const gateway = await serveWeb(manager, {
    root,
    profile: { mode: 'clean' },
    attachOnly: true,
    sessionId: one.id,
    host: 'build-box',
    account: 'dev',
  })
  t.after(() => gateway.close())

  const { origin } = new URL(gateway.url)
  const workspace: Workspace = hostWorkspace(gateway.url, (url, opts) =>
    fetch(url, { ...opts, headers: { ...opts?.headers, origin } }),
  )
  t.after(() => workspace.dispose())

  const overview = await workspace.list()
  assert.equal(overview.host, 'build-box')
  assert.equal(overview.account, 'dev')
  assert.equal(overview.managerId, manager.runId)
  assert.equal(overview.attachOnly, true)
  assert.equal(overview.pinnedSessionId, one.id)
  assert.deepEqual(
    overview.sessions.map((s) => s.id),
    [one.id],
  )
  assert.deepEqual(overview.history, [])

  // Never allow spawning a replacement shell or attaching to another session.
  const spawnAttempt = await postJson(gateway.url, '/open', {})
  assert.equal(spawnAttempt.status, 400)
  assert.match(String(spawnAttempt.body.message), /attach-only/i)

  const wrongSession = await postJson(gateway.url, '/open', {
    sessionId: two.id,
    managerId: manager.runId,
  })
  assert.equal(wrongSession.status, 403)
  assert.match(String(wrongSession.body.message), /not allowed/i)

  const wrongManager = await postJson(gateway.url, '/open', {
    sessionId: one.id,
    managerId: crypto.randomUUID(),
  })
  assert.equal(wrongManager.status, 409)
  assert.match(String(wrongManager.body.message), /sidecar changed/i)

  const badManager = await postJson(gateway.url, '/open', {
    sessionId: one.id,
    managerId: 'bad\nid',
  })
  assert.equal(badManager.status, 400)

  await assert.rejects(
    workspace.open({ sessionId: one.id, managerId: '' }, () => {}),
    /Invalid manager launch identity/,
  )

  const attached = await workspace.open(
    { sessionId: one.id, managerId: manager.runId },
    () => {},
  )
  assert.equal(attached.sessionId, one.id)
  assert.equal(attached.readOnly, false)
  await attached.detach()
  assert.equal((await manager.list()).length, 2)
})

test('CLI info and attach-only recovery flags refuse missing managers, replacements and unknown sessions', async (t) => {
  const base = realpathSync(mkdtempSync('/tmp/pac-'))
  const cwd = join(base, 'project')
  mkdirSync(cwd)
  const env = {
    PATH: '/usr/bin:/bin',
    HOME: base,
    XDG_STATE_HOME: join(base, 'state'),
    TERM: 'xterm-256color',
  }
  const call = (...args: string[]) =>
    spawnSync(process.execPath, [cli, '--clean', ...args], {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 8000,
    })

  t.after(() => rmSync(base, { recursive: true, force: true }))

  // Without a running manager, attach-only recovery and info never start one.
  assert.notEqual(call('info', '--json').status, 0)
  assert.match(call('web', '--attach-only').stderr, /No running manager/)
  assert.match(call('list', '--json').stdout, /^\[\]\n$/)
  assert.match(
    call('web', '--attach-only', '--allow-tasks').stderr,
    /cannot launch tasks/i,
  )
  assert.match(
    call('list', '--attach-only').stderr,
    /--attach-only requires web/,
  )
  assert.match(
    call('list', '--session', crypto.randomUUID()).stderr,
    /--session requires web/,
  )
  assert.match(
    call('list', '--manager', crypto.randomUUID()).stderr,
    /--manager requires/,
  )

  const server = spawn(process.execPath, [cli, '--clean', 'serve'], {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const serverDone = once(server, 'close')
  t.after(async () => {
    server.kill()
    await serverDone
  })
  const served = await Promise.race([once(server.stdout, 'data'), serverDone])
  assert.match(String(served[0]), /Serving/)

  const created = call('new', '--name', 'work')
  assert.equal(created.status, 0, created.stderr)
  const sessionId = created.stdout.trim()

  const infoResult = call('info', '--json')
  assert.equal(infoResult.status, 0, infoResult.stderr)
  const info = JSON.parse(infoResult.stdout) as {
    host: string
    account: string
    project: string
    managerId: string
    pid: number
    sessions: Array<{ id: string }>
  }
  assert.equal(info.project, cwd)
  assert.ok(info.host.length > 0)
  assert.ok(info.account.length > 0)
  assert.ok(info.managerId.length > 0)
  assert.deepEqual(
    info.sessions.map((s) => s.id),
    [sessionId],
  )

  // Wrong manager launch identity or missing session fails without spawning shells.
  const wrongRunId = crypto.randomUUID()
  assert.match(call('info', '--manager', wrongRunId).stderr, /Sidecar changed/i)
  assert.match(
    call('attach', sessionId, '--manager', wrongRunId).stderr,
    /Sidecar changed/i,
  )
  assert.match(
    call('watch', sessionId, '--manager', wrongRunId).stderr,
    /Sidecar changed/i,
  )
  assert.match(
    call('web', '--attach-only', '--manager', wrongRunId).stderr,
    /Sidecar changed/i,
  )
  assert.match(
    call('web', '--attach-only', '--session', crypto.randomUUID()).stderr,
    /Unknown session/,
  )

  // Starting attach-only web gateway pinned to the real manager and session succeeds on 127.0.0.1.
  const web = spawn(
    process.execPath,
    [
      cli,
      '--clean',
      'web',
      '--attach-only',
      '--manager',
      info.managerId,
      '--session',
      sessionId,
    ],
    { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const webDone = once(web, 'close')
  t.after(async () => {
    web.kill('SIGTERM')
    await webDone
  })
  let output = ''
  const link = await new Promise<string>((resolve, reject) => {
    web.stdout.on('data', (chunk) => {
      output += String(chunk)
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+\/#[-_a-zA-Z0-9]+/)
      if (match) resolve(match[0])
    })
    web.once('close', () =>
      reject(new Error('web gateway exited early: ' + output)),
    )
  })
  const { origin } = new URL(link)
  const listed = await postJson(link, '/list', {})
  assert.equal(listed.status, 200)
  assert.equal(listed.body.attachOnly, true)
  assert.equal(listed.body.managerId, info.managerId)
  assert.equal(listed.body.pinnedSessionId, sessionId)
  assert.equal((await postJson(link, '/open', {})).status, 400)
  assert.equal(new URL(origin).hostname, '127.0.0.1')

  web.kill('SIGTERM')
  await webDone

  // Pinned attach/watch must match exact session IDs only, never a collision
  // where another session was named after an ended session's UUID.
  assert.equal(call('kill', sessionId, '--yes').status, 0)
  const decoy = call('new', '--name', sessionId)
  assert.equal(decoy.status, 0, decoy.stderr)
  const decoyId = decoy.stdout.trim()
  assert.notEqual(decoyId, sessionId)
  assert.match(
    call('attach', sessionId, '--manager', info.managerId).stderr,
    /Unknown session/,
  )
  assert.match(
    call('watch', sessionId, '--manager', info.managerId).stderr,
    /Unknown session/,
  )
  assert.match(
    call('attach', 'work', '--manager', info.managerId).stderr,
    /Invalid session ID/,
  )
  assert.equal(call('kill', decoyId, '--yes').status, 0)
  assert.deepEqual(JSON.parse(call('list', '--json').stdout), [])

  // web --manager alone must also enforce attach-only on an empty clean manager.
  assert.match(
    call('web', '--manager', info.managerId, '--allow-tasks').stderr,
    /cannot launch tasks/i,
  )
  const managerOnly = spawn(
    process.execPath,
    [cli, '--clean', 'web', '--manager', info.managerId],
    { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const managerOnlyDone = once(managerOnly, 'close')
  t.after(async () => {
    managerOnly.kill('SIGTERM')
    await managerOnlyDone
  })
  let managerOnlyOut = ''
  const managerOnlyLink = await new Promise<string>((resolve, reject) => {
    managerOnly.stdout.on('data', (chunk) => {
      managerOnlyOut += String(chunk)
      const match = managerOnlyOut.match(
        /http:\/\/127\.0\.0\.1:\d+\/#[-_a-zA-Z0-9]+/,
      )
      if (match) resolve(match[0])
    })
    managerOnly.once('close', () =>
      reject(new Error('manager-only web exited early: ' + managerOnlyOut)),
    )
  })
  const emptyList = await postJson(managerOnlyLink, '/list', {})
  assert.equal(emptyList.status, 200)
  assert.equal(emptyList.body.attachOnly, true)
  assert.equal(emptyList.body.managerId, info.managerId)
  assert.deepEqual(emptyList.body.sessions, [])
  const blockedSpawn = await postJson(managerOnlyLink, '/open', {})
  assert.equal(blockedSpawn.status, 400)
  assert.match(String(blockedSpawn.body.message), /attach-only/i)
  managerOnly.kill('SIGTERM')
  await managerOnlyDone
  assert.deepEqual(JSON.parse(call('list', '--json').stdout), [])

  assert.equal(call('stop', '--yes').status, 0)
  await serverDone
})

test('CLI attach gates input and paste until the first snapshot is drawn while keeping detach active', async (t) => {
  const runCase = async (sendSnapshot: boolean) => {
    const script = `
      import { interactive } from ${JSON.stringify(ttyUrl)}
      const sent = []
      let listener
      const closed = Promise.withResolvers()
      const manager = {
        async open(receive) {
          listener = receive
          if (${sendSnapshot}) {
            // Draw only after the first input chunk has gone through the parser.
            process.stdin.once('data', () => setImmediate(() => {
              listener({
                type: 'snapshot',
                sessionId: '00000000-0000-0000-0000-000000000001',
                sequence: 1,
                snapshot: {
                  rows: 2,
                  cols: 20,
                  isAltScreen: false,
                  cursorRow: 0,
                  cursorCol: 0,
                  cursorVisible: true,
                  visibleLines: [{ row: 0, text: 'FRAME_READY' }, { row: 1, text: '' }],
                  cells: Array.from('FRAME_READY', (text, col) => ({ row: 0, col, width: 1, text })),
                },
              })
            }))
          }
          return {
            id: '00000000-0000-0000-0000-000000000001',
            pid: 1,
            closed: closed.promise,
            send(m) {
              sent.push(m)
              return true
            },
            async detach() {
              closed.resolve()
            },
          }
        },
      }
      await interactive(
        manager,
        '00000000-0000-0000-0000-000000000001',
        { mode: 'clean' },
        { waitForSnapshot: true },
      )
      process.stdout.write('\\nSENT=' + JSON.stringify(sent) + '\\n')
    `
    const term = pty.spawn(
      process.execPath,
      ['--input-type=module', '-e', script],
      {
        cols: 80,
        rows: 24,
        env: { PATH: '/usr/bin:/bin', TERM: 'xterm-256color' },
      },
    )
    let out = ''
    term.onData((chunk: string) => {
      out += chunk
    })
    const exited = new Promise<{ exitCode: number }>((resolve) =>
      term.onExit(resolve),
    )
    t.after(() => {
      try {
        term.kill()
      } catch {}
    })
    for (let i = 0; i < 100 && !out.includes('\x1b[?1049h'); i++)
      await delay(15)
    assert.ok(out.includes('\x1b[?1049h'), 'entered interactive mode')
    // Send paste and keystrokes before any snapshot arrives.
    const early = '\x1b[200~EARLY_PASTE\x1b[201~EARLY_KEY'
    term.write(sendSnapshot ? early + '\x1b[200~EARLY_SPLIT' : early)
    if (!sendSnapshot) {
      // Detach must work immediately even before the first frame arrives.
      term.write('\x1d')
    } else {
      for (let i = 0; i < 100 && !out.includes('FRAME_READY'); i++)
        await delay(20)
      assert.ok(out.includes('FRAME_READY'), 'drew initial snapshot')
      // Finish the early paste, then send a new one in the same chunk.
      term.write('_TAIL\x1b[201~\x1b[200~AFTER_PASTE\x1b[201~AFTER_KEY')
      await delay(50)
      term.write('\x1d')
    }
    const result = await Promise.race([
      exited,
      delay(5000, { exitCode: -1 }, { ref: false }),
    ])
    assert.equal(result.exitCode, 0)
    const match = /SENT=(\[.*\])/.exec(out)
    assert.ok(match, 'missing SENT output: ' + JSON.stringify(out))
    return JSON.parse(match[1]!) as Array<{ type: string; text?: string }>
  }

  const detachedEarly = await runCase(false)
  assert.deepEqual(
    detachedEarly.filter((m) => m.type !== 'resize'),
    [],
  )

  const afterFrame = await runCase(true)
  const forwarded = afterFrame.filter((m) => m.type !== 'resize')
  assert.deepEqual(
    forwarded.filter((m) => m.type === 'paste'),
    [{ type: 'paste', text: 'AFTER_PASTE' }],
  )
  assert.equal(
    forwarded
      .filter((m) => m.type === 'input')
      .map((m) => m.text)
      .join(''),
    'AFTER_KEY',
  )
})
