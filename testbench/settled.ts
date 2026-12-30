import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'

// The in-process fetch and Worker fakes reply explicitly or in microtasks.
// Give each promise chain one turn after a reply, cancellation or deadline.
export async function settled<T>(reply: Promise<T>) {
  const pending = Symbol()
  const result = await Promise.race([reply, setImmediate(pending)])
  assert.ok(result !== pending, 'Synthetic reply did not settle')
  return result
}

// With Date and setTimeout mocked, runAll advances to the last pending timer.
export function assertNoDeadlines(t: TestContext) {
  const now = Date.now()
  t.mock.timers.runAll()
  assert.equal(Date.now(), now, 'Finished operations retained a deadline')
}

// The synthetic transport completes in microtasks. A release must either
// settle or reach an explicitly advanced deadline, never a wall-clock delay.
export function transportTest(
  label: string,
  run: (t: TestContext) => Promise<void>,
) {
  test(label, async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
    await run(t)
    assertNoDeadlines(t)
  })
}
