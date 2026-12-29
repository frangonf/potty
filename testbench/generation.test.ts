import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fc from 'fast-check'
import { generation } from './generation.ts'

test('generation budgets honor bounded overrides and fail closed on invalid replay settings', () => {
  assert.deepEqual(generation(7, 5, {}), { seed: 7, numRuns: 5 })
  assert.deepEqual(
    generation(7, 5, {
      POTTY_TEST_SCALE: '100',
      POTTY_TEST_SEED: '-2147483648',
    }),
    {
      seed: -2147483648,
      numRuns: 500,
    },
  )
  for (const value of ['0', '1.5', '101', 'NaN'])
    assert.throws(() => generation(7, 5, { POTTY_TEST_SCALE: value }), /SCALE/)
  for (const value of [' ', 'xyz', '-2147483649', '2147483648'])
    assert.throws(() => generation(7, 5, { POTTY_TEST_SEED: value }), /SEED/)
  assert.throws(() => generation(7, 5, { POTTY_TEST_PATH: '0' }), /PATH/)
  assert.throws(
    () => generation(7, 5, { POTTY_TEST_SEED: '0', POTTY_TEST_PATH: 'a' }),
    /PATH/,
  )
})

test('the logged seed and path reproduce a shrunk counterexample on the first attempt', async () => {
  const seen: number[] = []
  const prop = fc.property(fc.nat(300), (n) => {
    seen.push(n)
    return n < 20
  })
  let path: string | undefined
  await assert.rejects(
    fc.assert(prop, generation(7, 50, {})),
    (error: Error) => {
      path = /path: "([\d:]+)"/.exec(error.message)?.[1]
      return true
    },
  )
  assert.ok(path?.includes(':'))
  assert.ok(seen.length > 1)
  seen.length = 0
  const replay = generation(0, 50, {
    POTTY_TEST_SEED: '7',
    POTTY_TEST_PATH: path,
  })
  await assert.rejects(fc.assert(prop, replay), /Property failed/)
  assert.deepEqual(seen, [20])
  seen.length = 0
  await fc.assert(
    fc.property(fc.nat(300), (n) => {
      seen.push(n)
    }),
    replay,
  )
  assert.deepEqual(seen, [20])
})
