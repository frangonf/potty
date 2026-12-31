import assert from 'node:assert/strict'
import { test } from 'node:test'
import { comparison } from './branch-comparison.ts'

const digest = (digit: string) => digit.repeat(64)
const base = {
  image: digest('1'),
  seed: digest('2'),
  client: digest('3'),
  server: digest('4'),
  archive: digest('5'),
}
const pr = { ...base, server: digest('6'), archive: digest('7') }
const initial = {
  status: 200,
  notes: ['Check the north fence', 'Refill the feeder', 'Call Ana'],
  alert: null,
}
const text = 'n'.repeat(199)
const saved = { ...initial, notes: [...initial.notes, text] }
const accepted = { ...initial, notes: [...saved.notes, text + '!'] }
const denied = { ...saved, status: 400, alert: 'Enter up to 200 characters' }
const steps = [
  [initial, initial],
  [saved, saved],
  [accepted, denied],
  [initial, { ...denied, status: 200 }],
]

test('only the fixed, verified comparison produces a bounded offline report', () => {
  const html = comparison(base, pr, steps)
  assert.match(html, /First difference .*200 characters/)
  assert.match(html, /HTTP 400/)
  assert.match(html, /Enter up to 200 characters/)
  for (const digest of [...Object.values(base), pr.server, pr.archive])
    assert.ok(html.includes(digest))
  assert.ok(Buffer.byteLength(html) < 8192)
  assert.match(html, /default-src 'none'/)
  assert.doesNotMatch(html, /<script|https?:|\bon\w+=/i)
})

test('reject mismatched inputs, identical builds and untrusted labels', () => {
  for (const key of ['image', 'seed', 'client'])
    assert.throws(() => comparison(base, { ...pr, [key]: digest('a') }, steps))
  for (const key of ['server', 'archive'] as const)
    assert.throws(() => comparison(base, { ...pr, [key]: base[key] }, steps))
  assert.throws(() => comparison(base, { ...pr, archive: '<img>' }, steps))
})

test('reject an early divergence, a rejected write that persisted or a coupled reset', () => {
  for (const [step, wrong] of [
    [1, initial],
    [2, { ...denied, notes: accepted.notes }],
    [2, { ...denied, alert: '<img src="local">' }],
    [3, initial],
  ] as const) {
    const changed = structuredClone(steps)
    changed[step]![1] = wrong
    assert.throws(() => comparison(base, pr, changed))
  }
})
