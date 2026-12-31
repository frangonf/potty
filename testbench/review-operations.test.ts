import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reviewOperations } from '../packages/session/src/review-operations.ts'

test('restart revokes immediately, drains an active file read and drops stale queued writes', async () => {
  const events: string[] = []
  const gate = reviewOperations(() => events.push('revoke'))
  const active = Promise.withResolvers<string>()
  const started = Promise.withResolvers<void>()
  const read = gate.file(async () => {
    events.push('reading')
    started.resolve()
    return active.promise
  })
  await started.promise
  const blocked = gate.file(async () => events.push('stale'))
  const next = gate.change(async () => events.push('service'))
  assert.deepEqual(events, ['reading', 'revoke'])
  assert.throws(gate.available, /unavailable/)
  await assert.rejects(
    gate.change(async () => {}),
    /unavailable/,
  )
  await assert.rejects(
    gate.file(async () => {}),
    /unavailable/,
  )
  active.resolve('before restart')
  assert.equal(await read, 'before restart')
  await assert.rejects(blocked, /unavailable/)
  await next
  assert.deepEqual(events, ['reading', 'revoke', 'service'])
  gate.available()
  assert.equal(await gate.file(async () => 5), 5)
})

test('queued operations have a finite bound and can continue after an error', async () => {
  const gate = reviewOperations(() => {})
  const first = Promise.withResolvers<number>()
  const pending = gate.file(() => first.promise)
  const rest = Array.from({ length: 7 }, (_, i) => gate.file(async () => i))
  await assert.rejects(
    gate.file(async () => 9),
    /queue/,
  )
  first.reject(Error('input refused'))
  await assert.rejects(pending, /refused/)
  assert.deepEqual(await Promise.all(rest), [0, 1, 2, 3, 4, 5, 6])
  await assert.rejects(
    gate.change(async () => {
      throw Error('offline')
    }),
    /offline/,
  )
  assert.equal(await gate.change(async () => 42), 42)
})

test('disposing while waiting for a file cannot start a replacement', async () => {
  const gate = reviewOperations(() => {})
  const hold = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  const read = gate.file(async () => {
    entered.resolve()
    await hold.promise
  })
  await entered.promise
  let started = false
  const restoring = gate.change(async () => {
    started = true
  })
  gate.close()
  hold.resolve()
  await read
  await assert.rejects(restoring, /unavailable/)
  assert.equal(started, false)
  assert.equal(gate.closed, true)
  assert.throws(gate.available)
})
