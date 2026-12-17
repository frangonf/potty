import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createKernel } from 'unkernel'
import {
  startBridge,
  readRequest,
} from '../dist/runtime/packages/session/bridge.mjs'
import { guestOptions } from '../dist/runtime/packages/session/options.mjs'

test('guest cannot mix virtual service access and a general network', () => {
  const network = { kind: 'gateway', token: 'x'.repeat(43) }
  assert.throws(() =>
    guestOptions(
      { network, proxy: { url: 'wss://proxy.test', hosts: ['api.test'] } },
      'https://a.test',
    ),
  )
  assert.equal(
    guestOptions({ network }, 'https://a.test').network.kind,
    'gateway',
  )
  assert.throws(() => guestOptions({ network }, 'http://lan.test'))
})
test('virtual service accepts one bounded fixed-length POST even across split bytes', async () => {
  const parse = (headers, path = '/v1/responses', body = '{}') => {
    const text = 'POST ' + path + ' HTTP/1.1\r\n' + headers + '\r\n\r\n' + body
    return readRequest(
      ReadableStream.from(
        Array.from(new TextEncoder().encode(text), (n) => Uint8Array.of(n)),
      ).getReader(),
    )
  }
  assert.deepEqual(
    await parse('Content-Length: 2'),
    new TextEncoder().encode('{}'),
  )
  for (const header of [
    'Content-Length: 2\r\nContent-Length: 2',
    'Content-Length: 2\r\nTransfer-Encoding: chunked',
    'Content-Length: 99999999',
    'Content-Length: 4',
    'x: a',
    'Content-Encoding: zstd\r\nContent-Length: 2',
  ])
    await assert.rejects(parse(header))
  await assert.rejects(parse('Content-Length: 2', '/admin'))
})
test(
  'real offline Linux can POST through a guest loopback relay more than once',
  { timeout: 30000 },
  async () => {
    const vm = await createKernel({ worker: false, memoryMiB: 384 })
    try {
      const seen = []
      await startBridge(vm, async (body) => {
        seen.push(new TextDecoder().decode(body))
        return new Response('hello from host', {
          headers: { 'Content-Type': 'text/event-stream' },
        })
      })
      for (const path of ['/v1/responses', '/no', '/v1/responses']) {
        const result = await vm.exec('busybox', [
          'wget',
          '-q',
          '-T',
          '4',
          '-O',
          '-',
          '--post-data={}',
          'http://127.0.0.1:8123' + path,
        ])
        if (path === '/no') assert.notEqual(result.exitCode, 0)
        else assert.equal(result.stdout, 'hello from host', result.stderr)
      }
      assert.deepEqual(seen, ['{}', '{}'])
    } finally {
      vm.stop()
    }
  },
)
