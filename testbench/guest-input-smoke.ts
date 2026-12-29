import assert from 'node:assert/strict'
import type { Browser } from 'playwright-core'

// Hold only input acknowledgements. The real worker still receives each
// request and owns the offline guest, shell, terminal modes and snapshots.
export async function testGuestInput(browser: Browser, origin: string) {
  const page = await browser.newPage()
  page.setDefaultTimeout(15000)
  let errors = 0
  page.on('pageerror', () => errors++)
  try {
    await page.goto(origin + '/index.html')
    await page
      .locator('pre')
      .filter({ hasText: 'potty$' })
      .waitFor({ state: 'attached' })
    await page.locator('textarea').focus()
    const trace = await page.evaluateHandle(() => {
      const post = Worker.prototype.postMessage
      let guest: Worker | undefined
      let paused = true
      const pending = new Set<number>()
      const held: Array<() => void> = []
      const keys: string[] = []
      Worker.prototype.postMessage = new Proxy(post, {
        apply(target, worker, args) {
          const { method, request, payload } = args[0]
          if (method === 'send' && payload.type === 'key') {
            if (!guest) {
              guest = worker as Worker
              const receive = guest.onmessage!.bind(guest)
              guest.onmessage = (event) => {
                if (pending.delete(event.data.request) && paused)
                  held.push(() => receive(event))
                else receive(event)
              }
            }
            if (worker !== guest) throw Error('Unexpected guest')
            pending.add(request)
            keys.push(payload.action + '-' + (payload.text ?? payload.code))
          }
          return Reflect.apply(target, worker, args)
        },
      })
      return (action: 'resume' | 'pause' | 'read') => {
        const delayed = held.length
        if (action === 'resume') {
          paused = false
          for (const receive of held.splice(0)) receive()
        } else if (action === 'pause') paused = true
        return { delayed, keys: keys.slice(), pending: pending.size }
      }
    })
    const suffix = '; echo guest-$v'
    const payload = 'abcdefghijklmnopqrstuvwxyz0123456789'
      .repeat(5)
      .slice(0, 150 - 2 - suffix.length)
    const command = 'v=' + payload + suffix
    // Real press and release for every character, including Enter.
    await page.keyboard.type(command)
    await page.keyboard.press('Enter')
    await page.waitForFunction((read) => read('read').delayed > 0, trace)
    await trace.evaluate((read) => read('resume'))
    assert.match(await page.locator('#message').innerText(), /^Connected/)
    await page.waitForFunction(
      (text) =>
        document
          .querySelector('pre')!
          .textContent.replaceAll('\n', '')
          .includes(text),
      'guest-' + payload,
    )
    const expected = [...command, 'Enter'].flatMap((key) => [
      'press-' + key,
      'release-' + key,
    ])
    await page.waitForFunction((read) => {
      const { keys, pending } = read('read')
      return keys.length >= 302 && pending === 0
    }, trace)
    const { keys } = await trace.evaluate((read) => read('pause'))
    assert.equal(keys.length, expected.length)
    assert.equal(
      keys.findIndex((key, i) => key !== expected[i]),
      -1,
      'Unexpected guest key order',
    )

    // Deliberately exceed the bounded queue without submitting a command.
    await page.keyboard.type('x'.repeat(600))
    await page
      .locator('#message')
      .filter({ hasText: /Input queue full/ })
      .waitFor()
    assert.equal(errors, 0)
    console.log(
      'Guest keyboard delivered all 302 events with delayed replies and reported overload',
    )
  } finally {
    await page.close()
  }
}
