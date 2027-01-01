import { test } from 'node:test'
import assert from 'node:assert/strict'
import { connection } from '../apps/review/src/links.ts'
import type { Run } from '../apps/review/src/reviews.ts'
const owner = (ctrl: AbortController) =>
  ({ env: { signal: ctrl.signal } }) as Run
const details = () => ({
  label: 'local',
  service: 'api',
  allowWrites: false,
  direction: 'replace' as const,
  expiresAt: Date.now() + 60000,
})
test('links revoke authority synchronously before closing transports and late attachments', async () => {
  const abort = new AbortController()
  const link = connection(owner(abort), details(), assert.fail)
  const events: number[] = []
  link.bind({
    close() {
      assert.ok(link.signal.aborted)
      events.push(1)
    },
  })
  link.bind({
    close() {
      link.close()
      events.push(2)
    },
  })
  const serve = link.count(async () => new Response('ok'))
  const request = new Request('http://localhost/')
  assert.equal((await serve(request)).status, 200)
  abort.abort()
  assert.throws(() =>
    link.bind({
      close() {
        events.push(3)
      },
    }),
  )
  await assert.rejects(serve(request))
  assert.equal(link.calls, 1)
  assert.deepEqual(events, [2, 1, 3])
})

test('socket handshakes share the request counter and check the wall clock on every open', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const link = connection(owner(new AbortController()), details(), assert.fail)
  link.recordRequest()
  assert.equal(link.calls, 1)
  t.mock.timers.setTime(link.expiresAt)
  assert.throws(() => link.recordRequest())
  assert.ok(link.signal.aborted)
  assert.equal(link.calls, 1)
})

test('a connection can report live activity from an SDK transport without recording URLs', () => {
  const ownerLife = new AbortController()
  const link = connection(owner(ownerLife), details(), assert.fail)
  const transport = { requestCount: 0, close: () => {} }
  link.bind(transport)
  assert.equal(link.calls, 0)
  transport.requestCount++
  assert.equal(link.calls, 1)
  link.close()
})
test('the first transport to end closes the rest and releases rejected setup', async () => {
  const abort = new AbortController()
  const link = connection(owner(abort), details(), assert.fail)
  const closed = Promise.withResolvers<void>()
  let count = 0
  link.bind({
    close() {
      count++
    },
    closed: closed.promise,
  })
  link.bind({
    close() {
      count++
    },
  })
  closed.resolve()
  await closed.promise
  assert.ok(link.signal.aborted)
  abort.abort()
  assert.equal(count, 2)
  assert.throws(() => connection(owner(abort), details(), assert.fail))
})
