import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import {
  mkdtempSync,
  lstatSync,
  chmodSync,
  rmSync,
  realpathSync,
  symlinkSync,
  existsSync,
} from 'node:fs'
import { join } from 'node:path'
import { line, request, call } from './pane-fixture.ts'
import { servePane as runtime } from '../dist/runtime/packages/sidecar/pane-socket.mjs'
const servePane =
  runtime as typeof import('../packages/sidecar/src/pane-socket.ts').servePane

function folder(t: TestContext) {
  const root = realpathSync(mkdtempSync('/tmp/pt-socket-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('pane sockets require a real private owner directory, enforce owner mode and revoke accepted connections', async (t) => {
  const root = folder(t)
  const run = async () => ({})
  chmodSync(root, 0o755)
  await assert.rejects(servePane(root, run), /private/i)
  chmodSync(root, 0o700)
  const alias = join(root, 'alias')
  symlinkSync(root, alias)
  await assert.rejects(servePane(alias, run), /private/i)
  const server = await servePane(root, run)
  t.after(() => server.close())
  const info = lstatSync(server.path)
  assert.ok(info.isSocket())
  assert.equal(info.mode & 0o777, 0o600)
  assert.equal(info.uid, process.getuid!())
  assert.deepEqual(
    await call(server.path, request('listPanes', { tty: null })),
    {},
  )
  chmodSync(server.path, 0o666)
  await assert.rejects(call(server.path, request('listPanes', { tty: null })))
  await server.close()
  assert.equal(existsSync(server.path), false)
  await assert.rejects(call(server.path, request('listPanes', { tty: null })))
})

test('revocation aborts pending requests and closes partial frames without waiting for the client', async (t) => {
  const active = Promise.withResolvers<AbortSignal>()
  const server = await servePane(folder(t), async (_msg, signal) => {
    active.resolve(signal)
    await new Promise((resolve) =>
      signal.addEventListener('abort', resolve, { once: true }),
    )
    return {}
  })
  t.after(() => server.close())
  const response = line(server.path, [
    JSON.stringify(request('hello', { protocol: 1 })) + '\n',
  ])
  const signal = await active.promise
  await server.close()
  assert.ok(signal.aborted)
  assert.equal(await response, '')
})

test('one v1 request per connection, split UTF-8 bytes and bounded errors without reflection', async (t) => {
  const received: unknown[] = []
  const server = await servePane(folder(t), async (msg) => {
    received.push(msg)
    if (msg.method === 'sendText') throw Error('private data')
    return { name: 'Potty', methods: [] }
  })
  t.after(() => server.close())
  const hello = request('hello', { protocol: 1 }, '/tmp/界')
  const bytes = Buffer.from(JSON.stringify(hello) + '\n')
  const at = bytes.indexOf('界') + 1
  assert.deepEqual(
    JSON.parse(
      await line(server.path, [bytes.subarray(0, at), bytes.subarray(at)]),
    ),
    {
      id: hello.id,
      result: { name: 'Potty', methods: [] },
    },
  )
  assert.deepEqual(received, [hello])
  const text = request('sendText', { pane: 'p1', text: 'private data' })
  const result = await line(server.path, [JSON.stringify(text) + '\n'])
  assert.ok(JSON.parse(result).error.message)
  assert.equal(JSON.parse(result).id, text.id)
  assert.ok(!result.includes('private data'))
  assert.deepEqual(received, [hello, text])
})

test('malformed, extra, oversized or ambiguous requests never reach pane operations', async (t) => {
  let calls = 0
  const server = await servePane(folder(t), async () => {
    calls++
    return {}
  })
  t.after(() => server.close())
  const valid = request('hello', { protocol: 1 })
  const from = { id: 'a', tab: 't' }
  const split = {
    from,
    direction: 'right',
    size: 0.4,
    tty: null,
    command: ['/bin/true'],
  }
  for (const bad of [
    null,
    [],
    { ...valid, id: '' },
    { ...valid, caller: { pid: 0, cwd: '/' } },
    { ...valid, caller: { pid: 123, cwd: 'relative' } },
    { ...valid, extra: true },
    request('hello', { protocol: 2 }),
    request('constructor', {}),
    request('listPanes', { tty: 1 }),
    request('split', { ...split, size: 1.2 }),
    request('split', { ...split, command: ['relative'] }),
    request('split', { ...split, direction: 'diagonal' }),
    request('split', { ...split, from: { ...from, pid: 1 } }),
    request('pasteKey', { pane: 1 }),
    request('sendText', { pane: 'a', text: 'bad\x1b[200~' }),
    request('sendText', { pane: 'a', text: '界'.repeat(5462) }),
    request('neighbor', { from, direction: 'next' }),
    request('focusPane', { pane: 'a', script: 'ignored' }),
  ]) {
    const reply = JSON.parse(
      await line(server.path, [JSON.stringify(bad) + '\n']),
    )
    assert.ok(reply.error?.message)
  }
  for (const raw of [
    '{',
    'a'.repeat(32769),
    JSON.stringify(valid) + '\n' + JSON.stringify(valid),
    Buffer.from([0xc3, 0x28]),
  ]) {
    const reply = await line(server.path, [raw, '\n'])
    assert.ok(JSON.parse(reply).error?.message)
  }
  assert.equal(calls, 0)
})
