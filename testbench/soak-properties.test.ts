import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fc from 'fast-check'
import { generation } from './generation.ts'
import { matrix, settings } from './soak-matrix.ts'

test('concurrent soak completions keep independent profile, repeat and failure identities', async () => {
  const cases = fc.record({
    profiles: fc.shuffledSubarray(
      ['host', 'guest', 'default', 'bounded', 'off'],
      { minLength: 1 },
    ),
    jobs: fc.integer({ min: 1, max: 10 }),
    runs: fc.integer({ min: 1, max: 2 }),
    outcomes: fc.array(
      fc.record({
        status: fc.constantFrom('ok', 'wrong profile', 'partial', 'error'),
        turns: fc.integer({ min: 1, max: 5 }),
      }),
      { minLength: 10, maxLength: 10 },
    ),
  })
  await fc.assert(
    fc.asyncProperty(cases, async ({ profiles, jobs, runs, outcomes }) => {
      const options = settings([
        '--profiles',
        profiles.join(','),
        '--jobs',
        String(jobs),
        '--runs',
        String(runs),
      ])
      const plan = profiles.map((profile) => ({ profile, run: 1 }))
      if (runs === 2)
        plan.push(
          ...profiles.toReversed().map((profile) => ({ profile, run: 2 })),
        )
      const suffix = (guest: boolean) => (guest ? 'guest-soak' : 'soak')
      const path = (i: number, guest: boolean, partial = false) =>
        '.potty-dev/run-r' +
        String(i).padStart(5, '0') +
        '/reports/' +
        suffix(guest) +
        (partial ? '-partial' : '') +
        '.json'
      let active = 0,
        peak = 0,
        index = 0
      const order: typeof plan = []
      const { results } = await matrix(options, {
        deadline: () => new AbortController().signal,
        isReport: () => true,
        async launch({ profile, run }) {
          order.push({ profile, run })
          const i = index++
          const outcome = outcomes[i]!
          peak = Math.max(peak, ++active)
          for (let turn = 0; turn < outcome.turns; turn++)
            await Promise.resolve()
          active--
          if (outcome.status === 'error') throw Error('launch failed')
          const partial = outcome.status === 'partial'
          const guest =
            outcome.status === 'wrong profile'
              ? profile !== 'guest'
              : profile === 'guest'
          return {
            code: partial ? 1 : 0,
            stdout: path(i, guest, partial) + '\n',
          }
        },
      })
      assert.deepEqual(order, plan)
      assert.equal(active, 0)
      assert.equal(peak, Math.min(jobs, plan.length))
      assert.deepEqual(
        results,
        plan.map(({ profile, run }, i) => {
          const { status } = outcomes[i]!
          return {
            profile,
            run,
            status: status === 'ok' ? 'completed' : 'failed',
            report:
              status === 'ok' || status === 'partial'
                ? path(i, profile === 'guest', status === 'partial')
                : null,
          }
        }),
      )
    }),
    generation(0x5ca1ab1e, 64),
  )
})
