import { test } from 'node:test'
import assert from 'node:assert/strict'
import { trustedImage } from '../packaging/review-images.mjs'
import { readFileSync } from 'node:fs'
import { hash } from 'node:crypto'
import { BaseDisk, createKernel } from 'unkernel/web'
import { GUEST_BUILD } from '../packages/protocol/src/files.ts'
import {
  parseListeners,
  guestListeners,
} from '../packages/session/src/review-listeners.ts'
import { replies } from '../dist/runtime/packages/session/replies.mjs'
import { requestService } from '../packages/session/src/review-http.ts'

const row = (port: number, ip = '0100007F', status = '0A') =>
  '   0: ' +
  ip +
  ':' +
  port.toString(16).padStart(4, '0').toUpperCase() +
  ' 00000000:0000 ' +
  status +
  ' 00000000:00000000 00:00000000 00000000  1000 0 65 1 0 0 0 0\n'
test('the guest inventory recognizes only unprivileged IPv4 loopback or wildcard TCP listeners', () => {
  const text =
    '  sl  local_address rem_address   st\n' +
    row(7788) +
    row(1024, '00000000') +
    row(65535) +
    row(0) +
    row(22) +
    row(443) +
    row(65536) +
    row(7788) +
    row(3333, '0100007F', '01') +
    row(5000, '0200007F') +
    row(9999, '0102A8C0') +
    row(1999, '00000000', '0B') +
    'malformed\n'
  assert.deepEqual(parseListeners(text), [1024, 7788, 65535])
  assert.deepEqual(parseListeners(''), [])
  assert.throws(
    () =>
      parseListeners(
        Array.from({ length: 129 }, (_, i) => row(4000 + i)).join(''),
      ),
    /many/i,
  )
  assert.throws(() => parseListeners('x'.repeat(131073)), /large/i)
})

test('worker socket inventory replies must be bounded and strictly ordered', () => {
  assert.deepEqual(
    replies.reviewListPorts([1024, 3000, 65535]),
    [1024, 3000, 65535],
  )
  for (const item of [
    null,
    {},
    '3000',
    [1],
    [70000],
    [3000, 3000],
    [5000, 3000],
    [true],
    Array.from({ length: 129 }, (_, i) => 2000 + i),
  ])
    assert.throws(() => replies.reviewListPorts(item), /worker reply/)
})

function fixture() {
  const reads = Promise.withResolvers<string>()
  let calls = 0
  const fetches: string[] = []
  const mock = {
    async exec(file: string, args: string[]) {
      assert.equal(file, '/bin/cat')
      assert.deepEqual(args, ['/proc/net/tcp'])
      calls++
      return { exitCode: 0, stdout: await reads.promise }
    },
    async fetch(path: string, options: RequestInit) {
      fetches.push(path)
      if (path.endsWith('/stream'))
        return new Response(
          new ReadableStream({
            start(c) {
              c.enqueue(Uint8Array.of(42))
            },
            cancel() {
              fetches.push('cancel')
            },
          }),
        )
      return new Response('ok ' + options.method)
    },
  }
  const ports = guestListeners(mock, [3000])
  return { ports, reads, fetches, count: () => calls }
}
const get = (port: MessagePort, path = '/', method = 'GET') =>
  requestService(
    port,
    new Request('http://localhost' + path, { method }),
    AbortSignal.timeout(2000),
  )
function open(
  lab: ReturnType<typeof fixture>,
  key = 1,
  port = 7788,
  expiresAt = Date.now() + 60000,
) {
  const { port1, port2 } = new MessageChannel()
  return {
    ready: lab.ports.servePort(key, { port, channel: port1, expiresAt }),
    client: port2,
  }
}
test('passive inspection and grant validation share a single pending inventory', async (t) => {
  const lab = fixture()
  t.after(() => lab.ports.dispose())
  const pending = lab.ports.listPorts()
  const item = open(lab)
  lab.reads.resolve(row(7788) + row(3000))
  assert.deepEqual(await pending, [3000, 7788])
  await item.ready
  assert.equal(lab.count(), 1)
  assert.deepEqual(lab.fetches, [])
  assert.equal(await (await get(item.client, '/x?a=2')).text(), 'ok GET')
  await assert.rejects(get(item.client, '/bad', 'POST'), /GET|HEAD/)
  assert.deepEqual(lab.fetches, ['http://localhost:7788/x?a=2'])
  const stream = await get(item.client, '/stream')
  const reader = stream.body!.getReader()
  assert.equal((await reader.read()).value![0], 42)
  const failed = assert.rejects(reader.read())
  lab.ports.releasePort(1)
  lab.ports.releasePort(1)
  await failed
  assert.equal(lab.fetches.at(-1), 'cancel')
  item.client.close()
})
test('grants cannot point to missing, privileged or managed services, outlast their wall clock budget or reuse a pending slot', async (t) => {
  const lab = fixture()
  t.after(() => lab.ports.dispose())
  const bad = async (key: number, port: number, deadline?: number) => {
    const item = open(lab, key, port, deadline)
    await assert.rejects(item.ready)
    item.client.close()
  }
  await bad(1, 80)
  await bad(1, 3000)
  await bad(1, 65536)
  await bad(1, 7333, Date.now() - 1)
  await bad(1, 7333, Date.now() + 600000)
  await bad(1, 7555, NaN)
  assert.equal(lab.count(), 0)
  const slots = Array.from({ length: 4 }, (_, i) => open(lab, i + 1, 7333 + i))
  await bad(1, 7700)
  await bad(8, 7333)
  await bad(9, 7700)
  lab.reads.resolve(row(7700) + [0, 1, 2, 3].map((i) => row(7333 + i)).join(''))
  await Promise.all(slots.map((s) => s.ready))
  lab.ports.releasePort(4)
  await bad(8, 7800)
  for (const slot of slots) slot.client.close()
})
test('reset and explicit cancellation make delayed inventory replies inert', async () => {
  for (const release of ['stop', 'reset'] as const) {
    const lab = fixture()
    const pending = open(lab)
    const reading = lab.ports.listPorts()
    if (release === 'stop') lab.ports.releasePort(1)
    else lab.ports.dispose()
    lab.reads.resolve(row(7788))
    await assert.rejects(pending.ready)
    if (release === 'stop') assert.deepEqual(await reading, [7788])
    else await assert.rejects(reading)
    pending.client.close()
    lab.ports.dispose()
    await assert.rejects(lab.ports.listPorts())
    assert.deepEqual(lab.fetches, [])
  }
})
test('a late inventory cannot authorize an expired view', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 5000 })
  const lab = fixture()
  const item = open(lab, 8, 7788, 6000)
  t.mock.timers.setTime(6000)
  lab.reads.resolve(row(7788))
  await assert.rejects(item.ready)
  item.client.close()
  lab.ports.dispose()
})
if (process.env.POTTY_REVIEW_VM_TEST === '1')
  test(
    'real offline Linux exposes a shell-launched HTTP listener only after a grant',
    { timeout: 30000 },
    async () => {
      const {
        image,
        profile: { sha256: sha },
      } = trustedImage('node')
      const kernel = readFileSync(
        new URL(import.meta.resolve('unkernel/unkernel.wasm')),
      )
      assert.equal(hash('sha256', kernel), GUEST_BUILD)
      const distro = new BaseDisk({
        identity: sha,
        size: image.length,
        read: (o, n) => image.subarray(o, o + n),
      })
      const vm = await createKernel({
        kernel,
        distro,
        cpus: 1,
        worker: false,
        memoryMiB: 384,
      })
      const ports = guestListeners(vm, [])
      const { port1, port2 } = new MessageChannel()
      try {
        assert.deepEqual(await ports.listPorts(), [])
        const code =
          'const fs=require("node:fs");require("node:http").createServer((req,res)=>{res.end("served "+req.url)}).listen(7733,"127.0.0.1",()=>fs.writeFileSync("/tmp/listening","yes"))'
        const start = await vm.exec(
          '/bin/sh',
          [
            '-ec',
            'setsid /usr/local/bin/node -e "$1" </dev/null >/tmp/out 2>&1 & until test -s /tmp/listening; do sleep 0.1; done',
            'test',
            code,
          ],
          { signal: AbortSignal.timeout(18000) },
        )
        assert.equal(start.exitCode, 0)
        assert.deepEqual(await ports.listPorts(), [7733])
        assert.equal(vm.stats().net, undefined)
        await ports.servePort(1, {
          port: 7733,
          expiresAt: Date.now() + 5000,
          channel: port1,
        })
        assert.equal(await (await get(port2, '/test')).text(), 'served /test')
        await assert.rejects(get(port2, '/test', 'POST'), /GET|HEAD/)
      } finally {
        ports.dispose()
        port2.close()
        await vm.stop()
      }
    },
  )
