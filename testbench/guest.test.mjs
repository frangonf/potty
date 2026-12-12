import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadWasm } from '../packages/sidecar/vt.mjs'
import { sessions } from '../packages/session/index.mjs'
import { ptyProvider } from '../packages/session/pty.mjs'
import { networkPolicy, guestOptions } from '../packages/session/options.mjs'
import { contract } from './session-contract.mjs'

test('guest requires explicit secure proxy, named HTTPS destinations and same-origin assets', () => {
  const origin = 'https://demo.test'
  const base = { assets: '/potty/' }
  const proxy = { url: 'wss://private.test/wisp/', hosts: ['api.example.org'] }
  assert.equal(guestOptions(base, origin).proxy, undefined)
  assert.throws(() =>
    guestOptions({ ...base, assets: 'https://third.party/' }, origin),
  )
  assert.throws(() => guestOptions({ ...base, proxy }, 'http://192.168.10.1'))
  for (const url of [
    'ws://proxy',
    'wss://user@proxy',
    'wss://proxy/?token=key',
  ]) {
    assert.throws(() =>
      guestOptions({ ...base, proxy: { ...proxy, url } }, origin),
    )
  }
  assert.throws(() =>
    guestOptions({ ...base, proxy: { ...proxy, hosts: ['*'] } }, origin),
  )
  const allow = networkPolicy(guestOptions({ ...base, proxy }, origin).proxy)
  const info = {
    transport: 'tcp',
    name: 'api.example.org',
    port: 443,
    protocol: 'tls',
  }
  assert.equal(allow(info), true)
  for (const change of [
    { name: 'other.api.example.org' },
    { name: undefined },
    { transport: 'udp' },
    { port: 22 },
    { protocol: 'http' },
  ])
    assert.equal(allow({ ...info, ...change }), false)
})

test('byte provider shares one engine per PTY across views, preserving output after detach', async () => {
  const { createTerminal } = await loadWasm()
  let started = 0
  const provider = ptyProvider({
    createTerminal,
    project: 'test',
    async spawn() {
      started++
      let output
      const exit = Promise.withResolvers()
      return {
        pid: 100,
        output: new ReadableStream({
          start(c) {
            output = c
          },
        }),
        ended: exit.promise,
        write(data) {
          if (data.includes('printf'))
            output.enqueue(new TextEncoder().encode('SDK_PASSED'))
          else if (data.includes('exit')) this.close()
        },
        async close() {
          output.close()
          exit.resolve({ type: 'exit', code: 11 })
        },
      }
    },
  })
  await contract(sessions(provider))
  assert.equal(started, 1)
})

test('guest tools require safe names, exact digests and same-origin assets', () => {
  const origin = 'https://demo.test'
  const tool = {
    name: 'opencode',
    url: '/tools/opencode',
    sha256: '1'.repeat(64),
  }
  assert.equal(
    guestOptions({ tools: [tool] }, origin).tools[0].url,
    origin + tool.url,
  )
  for (const change of [
    { name: '../bad' },
    { name: 'a b' },
    { url: 'https://example.com/tool' },
    { sha256: '' },
  ]) {
    assert.throws(() =>
      guestOptions({ tools: [{ ...tool, ...change }] }, origin),
    )
  }
  assert.throws(() => guestOptions({ tools: [tool, tool] }, origin))
})
