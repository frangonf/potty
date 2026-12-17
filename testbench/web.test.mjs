import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { realpathSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { request } from 'node:http'
import host from '../dist/runtime/packages/sidecar/host.cjs'
import { serveWeb } from '../dist/runtime/apps/web/server.mjs'
import { projectClient } from '../dist/runtime/apps/web/client.mjs'

async function lateSend() {
  const poll = Promise.withResolvers()
  const events = []
  const client = projectClient('test', async (path) => {
    if (path === '/open')
      return Response.json({ id: 'one', ready: { type: 'ready' } })
    if (path === '/next') return poll.promise
    return Response.json({}, { status: 404 })
  })
  const channel = await client.open({}, (m) => events.push(m))
  channel.send({ type: 'resize', cols: 90, rows: 24 })
  await delay(0)
  assert.equal(channel.send({ type: 'focus', focused: true }), false)
  return { poll, events }
}

test('a late send cannot discard a final poll already in transit', async () => {
  const { poll, events } = await lateSend()
  const exit = { type: 'exit', exitCode: 7 }
  poll.resolve(Response.json([exit]))
  await delay(0)
  assert.deepEqual(events, [{ type: 'ready' }, exit])
})

test('a missing stream still reports a failed poll after a late send', async () => {
  const { poll, events } = await lateSend()
  poll.resolve(Response.json({ message: 'Stream expired' }, { status: 404 }))
  await delay(0)
  assert.deepEqual(events, [
    { type: 'ready' },
    { type: 'error', message: 'Stream expired' },
  ])
})

async function setup(t, { tasks = false } = {}) {
  const base = realpathSync(mkdtempSync('/tmp/pw-'))
  const root = join(base, 'demo')
  mkdirSync(root)
  const manager = host.connectProject(
    host.projectBinding(root, { stateRoot: join(base, 'state') }),
    { cleanOnly: true, tasks },
  )
  const web = await serveWeb(manager, { root, profile: { mode: 'clean' } })
  t.after(async () => {
    await web.close()
    await manager.close()
    rmSync(base, { recursive: true, force: true })
  })
  const { origin, hash } = new URL(web.url)
  const token = hash.slice(1)
  const headers = {
    origin,
    authorization: 'Bearer ' + token,
    'content-type': 'application/json',
  }
  const post = (path, data, change = {}) =>
    fetch(origin + path, {
      method: 'POST',
      headers: { ...headers, ...change },
      body: JSON.stringify(data),
    })
  return {
    origin,
    token,
    post,
    manager,
    client: projectClient(token, (path, options) =>
      fetch(origin + path, {
        ...options,
        headers: { ...options.headers, origin },
      }),
    ),
  }
}
test('loopback gateway pins host, origin and bearer and never serves the token or arbitrary paths', async (t) => {
  const { origin, token, post } = await setup(t)
  const page = await fetch(origin)
  assert.match(
    page.headers.get('content-security-policy'),
    /frame-ancestors 'none'/,
  )
  assert.ok(!(await page.text()).includes(token))
  assert.equal((await fetch(origin + '/packages/sidecar/host.cjs')).status, 404)
  for (const change of [
    { authorization: 'Bearer bad' },
    { origin: 'https://example.org' },
    { origin: 'null' },
  ])
    assert.equal((await post('/list', {}, change)).status, 403)
  assert.equal(
    await new Promise((resolve, reject) =>
      request(origin, { headers: { host: 'other.test' } }, (res) => {
        res.resume()
        resolve(res.statusCode)
      })
        .on('error', reject)
        .end(),
    ),
    403,
  )
  assert.equal((await post('/open', { profile: { mode: 'user' } })).status, 400)
  assert.equal((await post('/shutdown', {})).status, 404)
  assert.equal((await post('/setSessionLimit', { limit: 8 })).status, 404)
  assert.equal((await (await post('/list', {})).json()).sessionLimit, 4)
  assert.equal((await post('/list', { pad: 'x'.repeat(70000) })).status, 413)
})
test('browser transport controls a clean shell, streams output and only allows bounded session input', async (t) => {
  const { client, post, manager } = await setup(t)
  const events = []
  const conn = await client.open({}, (m) => events.push(m))
  const sessions = await client.list()
  assert.equal(sessions.sessions.length, 1)
  assert.equal(
    (
      await post('/send', {
        id: conn.id,
        events: [{ type: 'setSessionLimit', limit: 8 }],
      })
    ).status,
    400,
  )
  assert.equal(await manager.setSessionLimit(2), 2)
  assert.equal((await client.list()).sessionLimit, 2)
  assert.equal(sessions.project, 'demo')
  assert.equal(
    (await post('/send', { id: conn.id, events: [{ type: 'shutdown' }] }))
      .status,
    400,
  )
  assert.equal(
    (
      await post('/send', {
        id: conn.id,
        events: [{ type: 'spawn', cols: 80, rows: 24 }],
      })
    ).status,
    400,
  )
  conn.send({ type: 'input', text: "printf '\\nBROWSER_%s\\n' OK\r" })
  for (
    let n = 0;
    n < 150 &&
    !events.some((m) =>
      m.snapshot?.visibleLines.some((l) => l.text === 'BROWSER_OK'),
    );
    n++
  )
    await delay(20)
  assert.ok(
    events.some((m) =>
      m.snapshot?.visibleLines.some((l) => l.text === 'BROWSER_OK'),
    ),
  )
  const watch = await client.open(
    { sessionId: sessions.sessions[0].id, observe: true },
    () => {},
  )
  assert.equal(
    (
      await post('/send', {
        id: watch.id,
        events: [{ type: 'input', text: 'exit\r' }],
      })
    ).status,
    403,
  )
  await watch.detach()
  await conn.detach()
  assert.equal((await manager.list())[0].attached, false)
})
test('session SDK hands off the same shell across host and browser without writing control sequences', async (t) => {
  const { sessions } =
    await import('../dist/runtime/packages/session/index.mjs')
  const { manager, client } = await setup(t)
  const workspace = sessions(client)
  const first = await workspace.create(() => {})
  const [{ pid }] = await manager.list()
  const seen = []
  const reader = await workspace.watch(first.sessionId, (m) => seen.push(m))
  assert.equal(reader.send({ type: 'kill' }), false)
  await first.detach()
  const native = await manager.open(() => {}, first.sessionId)
  assert.equal(native.pid, pid)
  native.send({ type: 'input', text: 'echo HANDOFF-$$\r' })
  for (
    let i = 0;
    i < 100 &&
    !seen.some((m) =>
      m.snapshot?.visibleLines.some((l) => l.text === 'HANDOFF-' + pid),
    );
    i++
  )
    await delay(20)
  assert.ok(
    seen.some((m) =>
      m.snapshot?.visibleLines.some((l) => l.text === 'HANDOFF-' + pid),
    ),
  )
  await native.detach()
  const returned = await workspace.attach(first.sessionId, () => {})
  assert.equal(returned.sessionId, first.sessionId)
  await workspace.dispose()
})

test('trusted React origin is explicit, still needs the capability and cannot launch tasks by default', async (t) => {
  const { manager } = await setup(t)
  const options = { root: '/demo', profile: { mode: 'clean' } }
  for (const appOrigin of [
    '*',
    'null',
    'http://example.org',
    'https://demo.test/path',
    'http://127.0.0.1:4333/',
  ]) {
    await assert.rejects(serveWeb(manager, { ...options, appOrigin }))
  }
  const appOrigin = 'http://127.0.0.1:5173'
  const web = await serveWeb(manager, { ...options, appOrigin })
  t.after(() => web.close())
  const { hostWorkspace } =
    await import('../dist/runtime/packages/session/index.mjs')
  const { origin } = new URL(web.url)
  const preflight = await fetch(origin + '/list', {
    method: 'OPTIONS',
    headers: { origin: appOrigin, 'access-control-request-method': 'POST' },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), appOrigin)
  for (const untrusted of ['https://elsewhere.test', 'null']) {
    const res = await fetch(origin + '/list', {
      method: 'OPTIONS',
      headers: { origin: untrusted },
    })
    assert.equal(res.headers.get('access-control-allow-origin'), null)
  }
  assert.throws(() => hostWorkspace(web.url.replace('127.0.0.1', 'other.test')))
  const send = (url, options) =>
    fetch(url, {
      ...options,
      headers: { ...options.headers, origin: appOrigin },
    })
  const bad = hostWorkspace(origin + '/#' + 'a'.repeat(43), send)
  await assert.rejects(bad.list(), /403/)
  const workspace = hostWorkspace(web.url, send)
  await assert.rejects(workspace.start({ argv: ['/bin/true'] }))
  const id = await workspace.start({ name: 'React shell' })
  const [shell] = (await workspace.list()).sessions
  assert.equal(id, shell.id)
  assert.equal(shell.name, 'React shell')
  await workspace.dispose()
})

test('gateway launches separate PTY jobs only with explicit task support', async (t) => {
  const { manager, post } = await setup(t, { tasks: true })
  const web = await serveWeb(manager, {
    root: '/demo',
    profile: { mode: 'clean' },
    allowTasks: true,
  })
  t.after(() => web.close())
  const { hostWorkspace } =
    await import('../dist/runtime/packages/session/index.mjs')
  const { origin } = new URL(web.url)
  const api = hostWorkspace(web.url, (url, opts) =>
    fetch(url, { ...opts, headers: { ...opts.headers, origin } }),
  )
  const id = await api.start({
    name: 'One',
    argv: ['/bin/sh', '-c', 'sleep 0.3;echo captured_test;exit 8'],
    capture: true,
  })
  await api.start({ name: 'Two' })
  for (let i = 0; i < 100 && !(await api.list()).history.length; i++)
    await delay(25)
  const overview = await api.list()
  assert.equal(overview.history[0].id, id)
  assert.equal(overview.history[0].exitCode, 8)
  assert.equal(overview.history[0].captured, true)
  assert.doesNotMatch(JSON.stringify(overview), /captured_test/)
  assert.equal((await post('/transcript', { sessionId: id })).status, 403)
  assert.equal(
    (await post('/open', { capture: true, argv: ['/bin/true'] })).status,
    400,
  )
  const second = hostWorkspace(web.url, (url, opts) =>
    fetch(url, { ...opts, headers: { ...opts.headers, origin } }),
  )
  assert.deepEqual(await second.transcript(id), {
    text: 'captured_test\n',
    truncated: false,
  })
  assert.equal(await second.transcript(crypto.randomUUID()), null)
  await second.dispose()
  assert.equal(overview.sessions[0].name, 'Two')
  await api.dispose()
})
