import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { sessions } from '../dist/runtime/packages/session/index.mjs'
import { PottyPanel } from '../dist/runtime/packages/react/index.mjs'

const id = crypto.randomUUID()
function fixture() {
  let detachCount = 0,
    sendCount = 0
  const provider = {
    async list() {
      return { sessions: [] }
    },
    async open(options, receive) {
      receive({ type: 'ready', sessionId: id, readOnly: !!options.observe })
      return {
        id: crypto.randomUUID(),
        send() {
          sendCount++
          return true
        },
        async detach() {
          detachCount++
        },
      }
    },
  }
  return { provider, counts: () => [detachCount, sendCount] }
}
test('SDK separates observer, controller and detached handles and rejects management frames', async () => {
  const { provider, counts } = fixture()
  const s = sessions(provider)
  const first = await s.create(() => {})
  assert.equal(first.sessionId, id)
  const observer = await s.watch(id, () => {})
  assert.equal(observer.send({ type: 'kill' }), false)
  assert.throws(() => first.send({ type: 'shutdown' }))
  assert.throws(() => first.send({ type: 'resize', cols: 0, rows: 24 }))
  assert.ok(first.send({ type: 'input', text: 'hello' }))
  await first.detach()
  assert.equal(first.send({ type: 'kill' }), false)
  await first.detach()
  const other = await s.attach(id, () => {})
  assert.notEqual(first.id, other.id)
  await s.dispose()
  assert.deepEqual(counts(), [3, 1])
  await assert.rejects(
    s.create(() => {}),
    /closed/i,
  )
  await assert.rejects(s.list(), /closed/i)
})
test('unmount before open resolves releases the late attachment and suppresses callbacks', async () => {
  const { provider, counts } = fixture()
  const gate = Promise.withResolvers()
  const old = provider.open
  provider.open = async (...args) => {
    await gate.promise
    return old(...args)
  }
  const client = sessions(provider)
  const events = []
  const late = client.attach(id, (e) => events.push(e))
  const done = client.dispose()
  gate.resolve()
  await assert.rejects(late)
  await done
  assert.deepEqual(events, [])
  assert.deepEqual(counts(), [1, 0])
})
test('React library renders on a server without accessing the DOM or opening a PTY', () => {
  const html = renderToString(
    createElement(PottyPanel, {
      workspace: {},
      sessionId: id,
      style: { height: 380 },
    }),
  )
  assert.match(html, /height:380px/)
})
test('transcripts require a supporting provider and validated output', async () => {
  const { provider } = fixture()
  const api = sessions(provider)
  await assert.rejects(api.start({ argv: ['/bin/true'], capture: true }))
  await assert.rejects(api.transcript(id))
  provider.transcript = async () => ({ text: '\x1b[2J', truncated: false })
  await assert.rejects(api.transcript(id))
  await assert.rejects(api.start({ capture: true }))
  await assert.rejects(api.open({ sessionId: id, capture: true }, () => {}))
  provider.transcript = async () => null
  assert.equal(await api.transcript(id), null)
  await api.dispose()
  await assert.rejects(api.transcript(id))
})
