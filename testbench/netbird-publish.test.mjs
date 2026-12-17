import test from 'node:test'
import assert from 'node:assert/strict'
import { bindPeer } from '../dist/runtime/packages/netbird/network.mjs'
import { guestOptions } from '../dist/runtime/packages/session/options.mjs'
import { publishGuest } from '../dist/runtime/packages/unkernel-netbird/index.mjs'

test('Guest publishing requires explicit unique TCP mappings and drops host fields', () => {
  const parse = (publish) =>
    guestOptions(
      { netbird: { deviceLogin: true, publish } },
      'https://example.test',
    ).netbird.publish
  const rule = { port: 443, guestPort: 3000 }
  assert.equal(parse(undefined), undefined)
  assert.deepEqual(parse([{ ...rule, host: 'localhost' }]), [rule])
  for (const value of [
    true,
    '',
    null,
    [rule, rule],
    [{ ...rule, port: 0 }],
    [{ ...rule, guestPort: 65536 }],
    Array.from({ length: 9 }, (_, i) => ({ ...rule, port: i + 1 })),
  ])
    assert.throws(() => parse(value))
})
test('Only declared listener ports open. A late accept closes on shutdown', async () => {
  const late = Promise.withResolvers()
  let stopped = 0,
    dropped = 0
  const raw = {
    listen() {},
    accept() {
      return late.promise
    },
    async unlisten() {
      stopped++
    },
    stop() {},
  }
  await assert.rejects(bindPeer(raw).listen(3000), { code: 'DENIED' })
  const peer = bindPeer(raw, undefined, [], [3000])
  await assert.rejects(peer.listen(3001), { code: 'DENIED' })
  const server = await peer.listen(3000)
  await assert.rejects(peer.listen(3000), { code: 'BUSY' })
  const pending = server.accept()
  await assert.rejects(server.accept(), { code: 'BUSY' })
  await peer.close()
  late.resolve({
    close() {
      dropped++
    },
  })
  await assert.rejects(pending, { code: 'CLOSED' })
  await server.close()
  assert.equal(stopped, 1)
  assert.equal(dropped, 1)
})
test('Closing a publisher cancels only its own pending guest connection', async () => {
  const stop = Promise.withResolvers(),
    connecting = Promise.withResolvers()
  let accepted = false,
    dropped = 0
  const listener = {
    async accept() {
      if (accepted) return stop.promise
      accepted = true
      return {
        close() {
          dropped++
        },
      }
    },
    async close() {
      stop.reject(Error('stopped'))
    },
  }
  const vm = {
    connect(port, { signal }) {
      connecting.resolve({ port, signal })
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(Error('aborted'))),
      )
    },
  }
  const service = await publishGuest(
    {
      async listen() {
        return listener
      },
    },
    vm,
    { port: 443, guestPort: 3000 },
  )
  const { port, signal } = await connecting.promise
  assert.equal(port, 3000)
  await service.close()
  await service.closed
  assert.equal(signal.aborted, true)
  assert.equal(dropped, 1)
})
