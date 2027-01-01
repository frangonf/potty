import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import type { BrowserContext } from 'playwright-core'

// Chromium can retain a debugger target after a worker unregisters.
// Check its registration and the clients it still controls independently.
export async function assertDisplays(
  context: BrowserContext,
  expected: string[],
) {
  const deadline = performance.now() + 3000
  for (;;) {
    const active: string[] = []
    const clients: string[] = []
    for (const worker of context.serviceWorkers()) {
      try {
        const { origin, registered, count } = await worker.evaluate(
          async () => {
            const scope = self as unknown as {
              registration: ServiceWorkerRegistration
              clients: { matchAll(): Promise<unknown[]> }
            }
            return {
              origin: location.origin,
              registered: !!scope.registration.active,
              count: (await scope.clients.matchAll()).length,
            }
          },
        )
        if (registered) active.push(origin)
        if (count) clients.push(origin)
      } catch (error) {
        if (context.serviceWorkers().includes(worker)) throw error
      }
    }
    const wanted = expected.toSorted()
    if (performance.now() >= deadline) {
      assert.deepEqual(
        active.sort(),
        wanted,
        'Active preview registrations. Origins with controlled clients: ' +
          (clients.sort().join() || 'none'),
      )
      assert.deepEqual(
        clients.sort(),
        wanted,
        'Origins with controlled clients',
      )
      return
    }
    if (
      active.sort().join() === wanted.join() &&
      clients.sort().join() === wanted.join()
    )
      return
    await delay(50)
  }
}
