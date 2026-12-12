import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { realpathSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { request } from 'node:http'
import host from '../packages/sidecar/host.cjs'
import { serveWeb } from '../apps/web/server.mjs'
import { projectClient } from '../apps/web/client.mjs'

async function setup(t) {
  const base = realpathSync(mkdtempSync('/tmp/pw-'))
  const root = join(base, 'demo')
  mkdirSync(root)
  const manager = host.connectProject(
    host.projectBinding(root, { stateRoot: join(base, 'state') }),
    { cleanOnly: true },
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
  assert.equal((await post('/list', { pad: 'x'.repeat(70000) })).status, 413)
})
test('browser transport controls a clean shell, streams output and only allows bounded session input', async (t) => {
  const { client, post, manager } = await setup(t)
  const events = []
  const conn = await client.open({}, (m) => events.push(m))
  const sessions = await client.list()
  assert.equal(sessions.sessions.length, 1)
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
  const { sessions } = await import('../packages/session/index.mjs')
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
