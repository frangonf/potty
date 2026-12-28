import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guestOptions as options } from '../dist/runtime/packages/session/options.mjs'
import { replies } from '../dist/runtime/packages/session/replies.mjs'
import { irohNetwork as network } from '../dist/runtime/packages/session/iroh.mjs'
import type { GuestOptions } from '../packages/session/src/guest.ts'
import type { NetBackend, NetConnectionEvents } from 'unkernel/web'

const guestOptions =
  options as typeof import('../packages/session/src/options.ts').guestOptions
const irohNetwork =
  network as typeof import('../packages/session/src/iroh.ts').irohNetwork

const origin = 'https://potty.test'
const dial = { relay: 'https://relay.test', mode: 'dial', port: 8080 } as const

test('Iroh needs an explicit role, one TCP port and a trusted relay origin', () => {
  const parse = (iroh: unknown, site = origin) =>
    guestOptions({ iroh: iroh as GuestOptions['iroh'] }, site).iroh
  assert.equal(parse(undefined), undefined)
  assert.deepEqual(parse({ ...dial, host: 'evil.test' }), dial)
  const local = { ...dial, relay: 'http://127.0.0.1:3838', mode: 'publish' }
  assert.deepEqual(parse(local, 'http://127.0.0.1:8000'), local)
  assert.throws(() => parse(local))
  assert.throws(() => parse(dial, 'http://potty.test'))
  for (const extra of [
    { mode: 'both' },
    { mode: undefined },
    { port: 0 },
    { port: 65536 },
    { port: 22.5 },
    { port: '22' },
    { relay: 'https://user@relay.test/' },
    { relay: 'https://relay.test/v1' },
    { relay: 'http://relay.test' },
    { relay: 'https://relay.test/?token=1' },
    { relay: 'https://relay.test/#key' },
    { relay: 'file:///tmp/' },
    { relay: 'wss://relay.test' },
  ])
    assert.throws(() => parse({ ...dial, ...extra }))
  for (const relay of ['https://Relay.Test', 'https://relay.test:443/'])
    assert.deepEqual(parse({ ...dial, relay }), dial)
  for (const relay of ['', 'relay.test', undefined])
    assert.throws(
      () => parse({ ...dial, relay }),
      /HTTPS relay origin without a path/,
    )
  for (const key of ['internet', 'network', 'netbird', 'proxy'])
    assert.throws(
      () => guestOptions({ iroh: dial, [key]: {} }, origin),
      /single network/,
    )
  assert.throws(
    () => guestOptions({ iroh: dial, workFiles: [] }, origin),
    /offline/,
  )
})

test('only an ephemeral public endpoint ID can accompany an Iroh boot reply', () => {
  assert.equal(replies.boot(undefined), undefined)
  const id = 'ab'.repeat(32)
  assert.equal(replies.boot(id), id)
  for (const invalid of ['', id.slice(1), id + '0', 'z'.repeat(64), {}, null])
    assert.throws(() => replies.boot(invalid))
})

test('only the paired dialer gets a single synthetic TCP destination', async () => {
  const local = '01'.repeat(32)
  const remote = '02'.repeat(32)
  const calls: string[] = []
  const peer = {
    id: () => local,
    pair: (id: string) => calls.push(id),
    async accept() {
      throw Error('unexpected accept')
    },
    async dial() {
      calls.push('dial')
      throw Error('refused')
    },
    async close() {
      calls.push('close')
    },
  }
  const link = irohNetwork(dial, peer)
  const net: NetBackend = link.backend
  assert.equal(net.udp, undefined)
  assert.equal(net.ping, undefined)
  const addr = { host: '198.18.0.1', port: 8080 }
  const events = {} as NetConnectionEvents
  assert.throws(() => net.connect(addr, events))
  await assert.rejects(net.lookup('peer.potty.test'), { code: 'ENOTFOUND' })
  for (const id of [local, '', 'not an id', remote + 'a'])
    assert.throws(() => link.pair(id))
  link.pair(remote)
  assert.throws(() => link.pair('03'.repeat(32)))
  assert.deepEqual(await net.lookup('Peer.Potty.Test.'), [addr.host])
  await assert.rejects(net.lookup('other.potty.test'), { code: 'ENOTFOUND' })
  for (const host of ['127.0.0.1', '10.0.2.2', '198.18.0.2', 'peer.potty.test'])
    assert.throws(() => net.connect({ ...addr, host }, events))
  assert.throws(() => net.connect({ ...addr, port: 8081 }, events))
  const closed = Promise.withResolvers<Error | null>()
  net.connect(addr, { ...events, onClose: closed.resolve })
  assert.match((await closed.promise)!.message, /Iroh connection failed/)
  net.close!()
  await link.close()
  assert.throws(() => net.connect(addr, events))
  await assert.rejects(net.lookup('peer.potty.test'))
  assert.deepEqual(calls, [remote, 'dial', 'close'])

  const publisher = irohNetwork({ ...dial, mode: 'publish' }, peer)
  await assert.rejects(publisher.listen(8081))
  publisher.pair(remote)
  await assert.rejects(publisher.backend.lookup('peer.potty.test'))
  assert.throws(() => publisher.backend.connect(addr, events))
  await publisher.close()
})

test(
  'the publisher acknowledges a flow only once guest loopback connects',
  { timeout: 3000 },
  async () => {
    const { publishGuest } =
      await import('../dist/runtime/packages/unkernel-netbird/index.mjs')
    const done = Promise.withResolvers<void>()
    const calls: string[] = []
    let accepted = 0
    const service = await publishGuest(
      {
        async listen() {
          return {
            async accept() {
              if (++accepted > 2) {
                await done.promise
                throw Error('closed')
              }
              const n = accepted
              return {
                async connected() {
                  calls.push('ack' + n)
                },
                async read() {
                  return null
                },
                async write() {},
                async end() {},
                close() {
                  calls.push('closed' + n)
                  if (n === 2) done.resolve()
                },
              }
            },
            async close() {
              done.resolve()
            },
          }
        },
      },
      {
        async connect(port: number) {
          calls.push('guest' + port)
          if (calls.length === 1) throw Error('no service')
          return {
            readable: new ReadableStream({
              start(c) {
                c.close()
              },
            }),
            writable: new WritableStream(),
            async close() {},
          }
        },
      },
      { port: 8080, guestPort: 8080 },
    )
    await done.promise
    await service.close()
    assert.equal(calls[0], 'guest8080')
    assert.ok(calls.includes('closed1'))
    assert.ok(!calls.includes('ack1'))
    assert.ok(calls.indexOf('ack2') > calls.lastIndexOf('guest8080'))
  },
)

test('a slow final drain outlasts the idle limit, which then applies again', async (t) => {
  const { publishGuest } =
    await import('../dist/runtime/packages/unkernel-netbird/index.mjs')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  const drained = Promise.withResolvers<void>()
  const never = new Promise<never>(() => {})
  let accepted = false,
    ending = false,
    closed = false
  const service = await publishGuest(
    {
      async listen() {
        return {
          async accept() {
            if (accepted) return never
            accepted = true
            return {
              read: () => never,
              async write() {},
              end() {
                ending = true
                return drained.promise
              },
              close() {
                closed = true
              },
            }
          },
          async close() {},
        }
      },
    },
    {
      async connect() {
        return {
          readable: new ReadableStream({
            start(c) {
              c.enqueue(new Uint8Array(1))
              c.close()
            },
          }),
          writable: new WritableStream(),
          async close() {},
        }
      },
    },
    { port: 8080, guestPort: 8080 },
  )
  await settle()
  assert.ok(ending)
  t.mock.timers.tick(180000)
  assert.equal(closed, false)
  drained.resolve()
  await settle()
  t.mock.timers.tick(59999)
  assert.equal(closed, false)
  t.mock.timers.tick(1)
  assert.equal(closed, true)
  await service.close()
})

test('cancelled Iroh dials stay bounded and late sockets cannot signal Linux', async () => {
  const wait = Promise.withResolvers<void>()
  let dials = 0,
    closed = 0,
    connected = 0
  const link = irohNetwork(dial, {
    id: () => 'ab'.repeat(32),
    pair() {},
    async accept() {
      throw Error('unexpected accept')
    },
    async close() {},
    async dial() {
      dials++
      await wait.promise
      return {
        async read() {
          return null
        },
        async write() {},
        async end() {},
        close() {
          closed++
        },
      }
    },
  })
  link.pair('cd'.repeat(32))
  await assert.rejects(link.listen(8080))
  const connect = () =>
    link.backend.connect(
      { host: '198.18.0.1', port: 8080 },
      {
        onConnect() {
          connected++
        },
        onClose() {
          assert.fail('cancelled socket notified Linux')
        },
        onData() {
          assert.fail('cancelled socket delivered data')
        },
        onEnd() {
          assert.fail('cancelled socket sent FIN')
        },
        onDrain() {
          assert.fail('cancelled socket drained')
        },
      },
    )
  for (let i = 0; i < 16; i++) connect().destroy()
  assert.throws(connect, /unavailable/)
  await link.close()
  wait.resolve()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(
    { dials, closed, connected },
    { dials: 16, closed: 16, connected: 0 },
  )
})
