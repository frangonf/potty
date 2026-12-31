import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openPreviewTab } from '../packages/session/src/preview.ts'

// Keep real, ordered MessagePorts but control the shell's acknowledgements.
// In a browser the previous shell event can already be queued on the owner
// while the host starts a replacement frame.
test(
  'only the current display revision can settle a refresh',
  { timeout: 5000 },
  async (t) => {
    const origin = 'https://display.invalid'
    const life = new AbortController()
    const events = new EventTarget()
    const ports: MessagePort[] = []
    let control: MessagePort
    const popup = {
      postMessage(data: string, target: string, [port]: MessagePort[]) {
        assert.equal(data, 'potty-view')
        assert.equal(target, origin)
        control = port!
        ports.push(control)
      },
    }
    t.after(() => {
      life.abort()
      for (const port of ports) port.close()
    })
    for (const [name, value] of Object.entries({
      window: Object.assign(events, { open: () => popup }),
      location: { origin: 'https://host.invalid' },
    })) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, name)
      Object.defineProperty(globalThis, name, { value, configurable: true })
      t.after(() => {
        if (previous) Object.defineProperty(globalThis, name, previous)
        else Reflect.deleteProperty(globalThis, name)
      })
    }
    function open(signal: AbortSignal) {
      const view = openPreviewTab({
        origin,
        environment: { signal, fetch: async () => new Response() },
      })
      events.dispatchEvent(
        Object.assign(new Event('message'), {
          source: popup,
          origin,
          data: 'potty-view-ready',
        }),
      )
      return view
    }
    function display() {
      return new Promise<number>((resolve) => {
        control.onmessage = ({ data, ports: channels }) => {
          if (data === 'stop') return
          assert.equal(data.type, 'display')
          ports.push(...channels)
          resolve(data.revision)
        }
      })
    }
    const view = open(life.signal)
    const initial = await display()
    control!.postMessage({ type: 'loaded', revision: initial })
    await view.ready
    const first = view.ready
    view.refresh()
    const middle = view.ready
    assert.notEqual(middle, first)
    const superseded = await display()
    view.refresh()
    const latest = view.ready
    assert.notEqual(latest, middle)
    const current = await display()
    await assert.rejects(middle, /superseded/i)
    assert.ok(current > superseded && superseded > initial)
    const outcomes: string[] = []
    void latest.then(
      () => outcomes.push('loaded'),
      () => outcomes.push('failed'),
    )
    control!.postMessage({ type: 'loaded', revision: superseded })
    control!.postMessage({ type: 'failed', revision: initial })
    control!.postMessage('loaded')
    control!.postMessage('failed')
    // A denied socket is an ordering fence on the same control stream.
    const { port1, port2 } = new MessageChannel()
    ports.push(port1)
    control!.postMessage({ type: 'potty-websocket', revision: current }, [
      port2,
    ])
    await new Promise<void>((resolve) => (port1.onmessage = () => resolve()))
    assert.deepEqual(outcomes, [])
    control!.postMessage({ type: 'loaded', revision: current })
    await latest
    assert.deepEqual(outcomes, ['loaded'])
    // Superseding a fire-and-forget refresh must not cause an unhandled
    // rejection. The last pending revision is aborted by the owner.
    view.refresh()
    view.refresh()
    life.abort()
    await assert.rejects(view.ready, /closed/i)
    await view.closed
    assert.throws(() => view.refresh(), /unavailable/i)

    const legacy = open(new AbortController().signal)
    try {
      assert.equal(await display(), 1)
      control!.postMessage('loaded')
      await legacy.ready
      assert.throws(() => legacy.refresh(), /update the preview assets/)
    } finally {
      legacy.dispose()
    }
  },
)
