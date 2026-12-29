import assert from 'node:assert/strict'
import { test } from 'node:test'
import { verifyInput, workload } from './input-load.ts'

test('input load has two fixed profiles and no project or gateway override', () => {
  const full = workload([])
  assert.ok(full.minimumRequests > 16377)
  assert.ok(full.keys > 8054)
  assert.equal(full.keys % full.resizeEvery, 0)
  assert.deepEqual(workload(['--profile']), { ...full, profile: true })
  assert.equal(full.profile, false)
  const smoke = workload(['--smoke'])
  assert.deepEqual(workload(['--smoke', '--profile']), {
    ...smoke,
    profile: true,
  })
  assert.equal(smoke.profile, false)
  assert.equal(smoke.keys / smoke.resizeEvery, 2)
  for (const flag of ['--project', '--gateway', '--keys', '--chromium'])
    assert.throws(() => workload([flag, 'override']))
})

test('a completed key count cannot hide unread replies, missing events or too few requests', () => {
  const plan = workload([])
  const complete = {
    requests: 17000,
    replies: 17000,
    consumed: 17000,
    presses: plan.keys,
    releases: plan.keys,
    resizes: plan.keys / plan.resizeEvery,
  }
  verifyInput(plan, complete)
  for (const field of Object.keys(complete) as (keyof typeof complete)[])
    assert.throws(() =>
      verifyInput(plan, { ...complete, [field]: complete[field] - 1 }),
    )
  assert.throws(() =>
    verifyInput(plan, {
      ...complete,
      requests: 16377,
      replies: 16377,
      consumed: 16377,
    }),
  )
})
