import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { trustedImage } from '../packaging/review-images.mjs'
import { hash } from 'node:crypto'
import { on } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { BaseDisk, createKernel } from 'unkernel/web'
import { GUEST_BUILD } from '../packages/protocol/src/files.ts'
import {
  parseReview,
  reviewManifest,
  type ReviewManifest,
} from '../packages/protocol/src/review.ts'
import { packReview } from '../packaging/review.mjs'
import { writeVite } from '../packaging/review-vite.mjs'
import { startStandby } from '../packages/session/src/review-standby.ts'
import { serveWebSocket } from '../packages/session/src/review-ws.ts'
import {
  runtimeTarget,
  prepareRuntime,
  claim,
} from '../packages/session/src/review-prepare.ts'
import type { ReviewDisk } from '../packages/session/src/review-types.ts'
import {
  installReview,
  runServices,
} from '../packages/session/src/review-runtime.ts'

const node = '/usr/local/bin/node'
const python = '/usr/local/bin/python3'
function input(runtime: 'node' | 'fastapi' = 'node') {
  return reviewManifest({
    version: 1,
    runtime,
    memoryMiB: 384,
    services: {
      api: {
        port: 3000,
        argv: runtime === 'node' ? [node, 'server.mjs'] : [python, 'notes.py'],
        paths: ['/api'],
        health: '/api/test',
      },
    },
    preview: { service: 'api' },
    editable: [runtime === 'node' ? 'server.mjs' : 'notes.py'],
  })
}

const disk: ReviewDisk = {
  sha256: 'a'.repeat(64),
  url: 'https://owner.invalid/base.erofs',
  bytes: 4096,
  prefetch: [0],
  ranges: [[4096, 'a'.repeat(64)]],
}
const target = {
  runtime: 'node' as const,
  memoryMiB: 384,
  entry: 'server.mjs',
  port: 3000,
  service: 'api',
}
const live = {
  runtime: 'vite',
  memoryMiB: 512,
  service: 'api',
  port: 3000,
  entry: 'server.mjs',
} as const
function development() {
  return reviewManifest(
    JSON.parse(readFileSync('examples/review-vite/app.json', 'utf8')),
  )
}
test('preparing live edits requires an explicit mode and the fixed two-service contract', () => {
  assert.deepEqual(runtimeTarget(development()), { ...target, memoryMiB: 512 })
  assert.deepEqual(runtimeTarget(development(), 'development'), live)
  assert.equal(runtimeTarget(input(), 'development'), undefined)
  for (const extra of [
    { runtime: 'fastapi' },
    { memoryMiB: 384 },
    { network: 'internet' },
    { development: 'api' },
    { preview: { service: 'vite' } },
  ]) {
    const manifest = Object.assign(development(), extra)
    assert.equal(runtimeTarget(manifest, 'development'), undefined)
  }
  for (const name of ['api', 'vite']) {
    for (const extra of [
      { argv: [node, 'custom.mjs'] },
      { argv: [node, '/opt/vite/serve.mjs', '--host'] },
      { cwd: 'other' },
      { port: 4321 },
      { dependsOn: name === 'api' ? ['vite'] : [] },
      { restart: 'on-failure' },
      { health: '/different' },
      { paths: ['/other'] },
    ]) {
      const manifest = development()
      Object.assign(manifest.services[name]!, extra)
      assert.equal(runtimeTarget(manifest, 'development'), undefined)
    }
  }
  const extra = development()
  extra.services.other = {
    ...extra.services.api!,
    port: 8000,
    paths: ['/other'],
  }
  assert.equal(runtimeTarget(extra, 'development'), undefined)
})
test('only simple foreground entry points can use a prepared runtime', () => {
  assert.deepEqual(runtimeTarget(input()), target)
  assert.deepEqual(runtimeTarget(input('fastapi')), {
    ...target,
    runtime: 'fastapi',
    entry: 'notes.py',
  })
  for (const extra of [
    { argv: [node, '-e', 'bad'] },
    { argv: [node, '--foo.mjs'] },
    { argv: [node, 'a/b.mjs'] },
    { argv: [node, 'a..b.mjs'] },
    { argv: [node, 'x.py'] },
    { argv: [node, 'bad.mjs\n'] },
    { argv: [python, 'server.mjs'] },
    { argv: ['/usr/bin/node', 'server.mjs'] },
    { argv: [node, 'server.mjs', 'arg'] },
    { argv: [node, 'server.mjs;echo'] },
    { restart: 'on-failure' },
    { cwd: 'other' },
    { port: 90000 },
  ]) {
    const value = input()
    Object.assign(value.services.api!, extra)
    assert.equal(runtimeTarget(value), undefined)
  }
  const multi = input()
  multi.services.other = {
    ...multi.services.api!,
    port: 4100,
    paths: ['/other'],
  }
  assert.equal(runtimeTarget(multi), undefined)
  multi.development = 'other'
  assert.deepEqual(runtimeTarget(multi), target)
})

function fixture(
  t: TestContext,
  response: 'success' | 'pending' | 'invalid' = 'success',
) {
  const prior = ['Worker', 'location'].map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
  )
  let calls = 0,
    stops = 0
  let message: unknown
  let latest: Fake | undefined
  class Fake {
    onmessage?: (event: { data: unknown }) => void
    onerror?: (event: { message: string }) => void
    constructor(url: URL, options: WorkerOptions) {
      assert.equal(url.href, 'https://owner.invalid/potty/worker.mjs')
      assert.equal(options.type, 'module')
      calls++
      latest = this
    }
    postMessage(data: unknown) {
      message = structuredClone(data)
      if (response === 'pending') return
      queueMicrotask(() =>
        this.onmessage?.({
          data:
            response === 'success'
              ? { prepared: true }
              : { prepared: true, extra: true },
        }),
      )
    }
    terminate() {
      stops++
    }
  }
  Object.defineProperties(globalThis, {
    Worker: { configurable: true, value: Fake },
    location: { configurable: true, value: new URL('https://owner.invalid') },
  })
  t.after(() => {
    for (const [key, d] of prior)
      if (d) Object.defineProperty(globalThis, key, d)
      else Reflect.deleteProperty(globalThis, key)
  })
  return {
    calls: () => calls,
    stops: () => stops,
    message: () => message,
    get latest() {
      return latest
    },
  }
}

const config = { target, disk }
const matching = {
  assets: 'https://owner.invalid/potty/',
  disk,
  target,
  cache: true,
}
test('live edits standby sends only fixed data and cannot cross modes, change settings, outlive cancellation or be reused', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 5000 })
  const lab = fixture(t)
  const plan = { ...matching, target: live }
  for (const extra of [
    { service: 'other' },
    { entry: 'other.mjs' },
    { memoryMiB: 384 },
    { port: 3001 },
    { argv: [node] },
  ])
    await assert.rejects(
      prepareRuntime({ disk, target: { ...live, ...extra } as typeof live }),
    )
  assert.equal(lab.calls(), 0)
  const stop = new AbortController()
  const prepared = await prepareRuntime({
    disk,
    target: live,
    signal: stop.signal,
  })
  assert.deepEqual(lab.message(), { method: 'prepareRuntime', payload: plan })
  assert.throws(
    () => claim(prepared, { ...plan, target: { ...target, memoryMiB: 512 } }),
    /incompatible/i,
  )
  assert.throws(
    () => claim(prepared, { ...plan, disk: { ...disk, prefetch: [] } }),
    /incompatible/i,
  )
  assert.equal(prepared.available, true)
  stop.abort()
  assert.throws(() => claim(prepared, plan), /unavailable/i)
  const expired = await prepareRuntime({ disk, target: live, idleMs: 1200 })
  t.mock.timers.tick(1200)
  assert.throws(() => claim(expired, plan), /unavailable/i)
  const next = await prepareRuntime({ disk, target: live })
  const worker = claim(next, plan)
  assert.throws(() => claim(next, plan), /unavailable/i)
  assert.equal(lab.stops(), 2)
  worker.terminate()
})
test('standby receives only trusted install data and a validated recipe, then transfers ownership once', async (t) => {
  const lab = fixture(t)
  const signal = new AbortController()
  const fresh = await prepareRuntime({ ...config, signal: signal.signal })
  assert.equal(lab.calls(), 1)
  assert.deepEqual(lab.message(), {
    method: 'prepareRuntime',
    payload: matching,
  })
  assert.equal(fresh.available, true)
  assert.ok(fresh.expiresAt > Date.now())
  const owner = claim(fresh, matching)
  assert.equal(owner, lab.latest)
  assert.equal(fresh.available, false)
  assert.throws(() => claim(fresh, matching), /unavailable/)
  fresh.dispose()
  signal.abort()
  assert.equal(lab.stops(), 0)
  owner.terminate()
  assert.equal(lab.stops(), 1)
})
test('unapproved fields, credentials and invalid targets cannot initiate preparation', async (t) => {
  const lab = fixture(t)
  for (const extra of [
    { signal: AbortSignal.abort() },
    { assets: 'https://assets.invalid/' },
    { secret: 'bad' },
    { cache: 1 },
    { disk: { ...disk, url: 'https://private.invalid/a' } },
    { idleMs: 0 },
    { idleMs: 300001 },
    { idleMs: 1.5 },
    { target: { ...target, entry: '../server.mjs' } },
    { target: { ...target, service: 'bad/a' } },
    { target: { ...target, runtime: 'unknown' } },
    { target: { ...target, argv: ['a'] } },
    { target: { ...target, memoryMiB: 8192 } },
    { target: { ...target, port: 0 } },
    { egress: true },
    { artifact: { bytes: new Uint8Array(1) } },
  ])
    await assert.rejects(
      prepareRuntime({ ...config, ...extra } as typeof config),
    )
  assert.equal(lab.calls(), 0)
})
test('claim checks the entire installed runtime and service contract', async (t) => {
  const lab = fixture(t)
  const fresh = await prepareRuntime(config)
  for (const mismatch of [
    { cache: false },
    { assets: 'https://owner.invalid/other/' },
    { disk: { ...disk, sha256: 'b'.repeat(64) } },
    { disk: { ...disk, url: '/other' } },
    { disk: { ...disk, ranges: [[4096, 'c'.repeat(64)]] } },
    { target: { ...target, entry: 'other.mjs' } },
    { target: { ...target, memoryMiB: 512 } },
    { target: { ...target, port: 4100 } },
  ])
    assert.throws(
      () => claim(fresh, { ...matching, ...mismatch } as typeof matching),
      /incompatible/i,
    )
  assert.equal(fresh.available, true)
  assert.throws(() => claim({ ...fresh }, matching), /unavailable/i)
  fresh.dispose()
  fresh.dispose()
  assert.equal(lab.stops(), 1)
  assert.equal(fresh.available, false)
})
test('idle deadline also applies when timers were suspended', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 5000 })
  const lab = fixture(t)
  const fresh = await prepareRuntime({ ...config, idleMs: 1500 })
  t.mock.timers.setTime(6500)
  assert.equal(fresh.available, false)
  assert.throws(() => claim(fresh, matching), /unavailable/i)
  assert.equal(lab.stops(), 1)
  const next = await prepareRuntime({ ...config, idleMs: 1500 })
  t.mock.timers.tick(1500)
  assert.equal(lab.stops(), 2)
  assert.equal(next.available, false)
})
test('abort, worker loss and invalid replies destroy unclaimed preparations', async (t) => {
  const c = new AbortController()
  const lab = fixture(t)
  const first = await prepareRuntime({ ...config, signal: c.signal })
  c.abort()
  assert.equal(first.available, false)
  const second = await prepareRuntime(config)
  lab.latest?.onerror?.({ message: 'lost worker' })
  assert.equal(second.available, false)
  assert.equal(lab.stops(), 2)
})
test('cancellation while loading closes the dedicated worker', async (t) => {
  const lab = fixture(t, 'pending')
  const c = new AbortController()
  const result = prepareRuntime({ ...config, signal: c.signal })
  c.abort()
  await assert.rejects(result)
  assert.equal(lab.stops(), 1)
})
test('invalid standby response cannot be adopted', async (t) => {
  const lab = fixture(t, 'invalid')
  await assert.rejects(prepareRuntime(config), /standby/i)
  assert.equal(lab.stops(), 1)
})

async function viteGuest(t: TestContext) {
  const { image, profile } = trustedImage('vite')
  const kernel = readFileSync(
    new URL(import.meta.resolve('unkernel/unkernel.wasm')),
  )
  assert.equal(hash('sha256', kernel), GUEST_BUILD)
  const vm = await createKernel({
    kernel,
    cpus: 1,
    worker: false,
    memoryMiB: 512,
    distro: new BaseDisk({
      identity: profile.sha256,
      size: image.length,
      read: (offset, n) => image.subarray(offset, offset + n),
    }),
  })
  t.after(async () => {
    await vm.stop()
  })
  return vm
}

if (process.env.POTTY_REVIEW_VM_TEST === '1') {
  test(
    'a broken prepared API leaves no waiting Vite process during inspection',
    { timeout: 120000 },
    async (t) => {
      const vm = await viteGuest(t)
      const waiting = await startStandby(vm, live)
      await installReview(
        vm,
        [
          {
            path: 'server/server.mjs',
            bytes: new TextEncoder().encode(`
        import fs from 'node:fs'
        if (fs.statSync('/tmp/potty-vite-activate').isFIFO() && fs.existsSync('/tmp/potty-vite-ready'))
          fs.writeFileSync('/tmp/api-started-first', 'yes')
        process.exit(1)
      `),
          },
        ],
        true,
      )
      const owner = await runServices(vm, development(), true, {
        prepared: waiting,
        startup: 'inspect',
      })
      assert.equal(owner.pids.size, 0)
      await assert.rejects(owner.restart('vite'), /dependency/i)
      const check = await vm.exec('/bin/sh', [
        '-ec',
        // Guest init reaps a terminated process on its next polling cycle.
        'test -s /tmp/api-started-first; test ! -e /tmp/potty-vite-activate; test ! -e /tmp/potty-vite-ready; for i in 1 2 3 4 5; do kill -0 "$1" 2>/dev/null || exit 0; sleep 0.3; done; ! kill -0 "$1"',
        'check',
        String(waiting.vitePid),
      ])
      assert.equal(check.exitCode, 0, check.stdout + check.stderr)
    },
  )

  test(
    'live edits standby has no project data or listeners until consent, then serves SQLite and real Vite HMR',
    { timeout: 150000 },
    async (t) => {
      const root = mkdtempSync(join(tmpdir(), 'potty-prepare-vite-'))
      t.after(() => rmSync(root, { recursive: true, force: true }))
      const vm = await viteGuest(t)
      const waiting = await startStandby(vm, live)
      assert.equal(vm.stats().net, undefined)
      assert.ok(waiting.vitePid && waiting.vitePid !== waiting.pid)
      assert.equal(
        (
          await vm.exec('/bin/sh', [
            '-ec',
            'cd /tmp/potty-app; test "$(ls -A)" = server.mjs; test ! -s server.mjs',
          ])
        ).exitCode,
        0,
      )
      const { manifest, files } = parseReview(packReview(await writeVite(root)))
      assert.deepEqual(runtimeTarget(manifest, 'development'), live)
      await installReview(vm, files, true)
      await assert.rejects(
        runServices(vm, manifest, false, { prepared: waiting }),
        /incompatible/i,
      )
      for (const port of [3000, 5173])
        await assert.rejects(
          vm.fetch('http://localhost:' + port + '/', {
            signal: AbortSignal.timeout(2000),
          }),
        )
      const owner = await runServices(vm, manifest, true, { prepared: waiting })
      assert.equal(owner.pids.get('api'), waiting.pid)
      assert.equal(owner.pids.get('vite'), waiting.vitePid)
      async function get(path: string) {
        const response = await vm.fetch('http://localhost:5173' + path, {
          signal: AbortSignal.timeout(15000),
        })
        assert.equal(response.status, 200)
        return response.text()
      }
      assert.match(await get('/api/notes'), /Check the north fence/)
      assert.match(await get('/'), /\/@vite\/client/)
      assert.match(await get('/main.jsx'), /import.meta.hot.accept/)
      assert.match(await get('/Card.jsx'), /Field notes/)
      const token = (await get('/@vite/client')).match(
        /const wsToken = ["']([^"']+)["']/,
      )?.[1]
      assert.ok(token)
      const { port1, port2 } = new MessageChannel()
      const abort = new AbortController()
      const events = on(port2, 'message', {
        signal: AbortSignal.timeout(30000),
      })
      async function next() {
        const message = (await events.next()).value![0]
        if (message.type !== 'data') return message
        port2.postMessage({ type: 'ack' })
        return JSON.parse(message.data)
      }
      try {
        serveWebSocket(
          vm,
          5173,
          '/__vite_hmr?token=' + encodeURIComponent(token),
          ['vite-hmr'],
          port1,
          abort.signal,
        )
        assert.deepEqual(await next(), { type: 'open', protocol: 'vite-hmr' })
        assert.equal((await next()).type, 'connected')
        const original = (await owner.files()).find(
          (f) => f.path === 'Card.jsx',
        )!
        const changed = new TextDecoder()
          .decode(original.bytes)
          .replace('Field notes', 'Prepared notes')
        await owner.write(original.path, new TextEncoder().encode(changed))
        const event = await next()
        assert.equal(event.type, 'update')
        assert.equal(event.updates[0].acceptedPath, '/Card.jsx')
        assert.match(await get('/Card.jsx?t=' + Date.now()), /Prepared notes/)
      } finally {
        abort.abort()
        await events.return?.()
        port2.close()
      }
      await owner.restart('vite')
      assert.notEqual(owner.pids.get('vite'), waiting.vitePid)
      assert.match(await get('/Card.jsx'), /Prepared notes/)
    },
  )
}

if (process.env.POTTY_REVIEW_VM_TEST === '1')
  for (const runtime of ['node', 'fastapi'] as const) {
    test(
      runtime +
        ' standby has no project code and only starts the chosen main after staging',
      { timeout: 140000 },
      async () => {
        const {
          image,
          profile: { sha256: expected },
        } = trustedImage(runtime)
        const kernel = readFileSync(
          new URL(import.meta.resolve('unkernel/unkernel.wasm')),
        )
        assert.equal(hash('sha256', kernel), GUEST_BUILD)
        const distro = new BaseDisk({
          identity: expected,
          size: image.length,
          read: (offset, n) => image.subarray(offset, offset + n),
        })
        const vm = await createKernel({
          kernel,
          distro,
          memoryMiB: 384,
          cpus: 1,
          worker: false,
        })
        try {
          const manifest: ReviewManifest = input(runtime)
          const target = runtimeTarget(manifest)!
          const ready = await startStandby(vm, target)
          assert.equal(vm.stats().net, undefined)
          const pre = await vm.exec('/bin/sh', [
            '-ec',
            'test ! -s "$1"; test ! -f /tmp/already-ran',
            'check',
            '/tmp/potty-app/' + target.entry,
          ])
          assert.equal(pre.exitCode, 0)
          await assert.rejects(vm.fetch('http://localhost:3000/api/test'))
          const source =
            runtime === 'node'
              ? `
       import fs from 'node:fs'
       import http from 'node:http'
       import {DatabaseSync} from 'node:sqlite'
       import {Worker} from 'node:worker_threads'
       if (!import.meta.main || process.execArgv.length || process.argv[1]!=='/tmp/potty-app/server.mjs') process.exit(1)
       fs.writeFileSync('/tmp/already-ran','yes')
       const db=new DatabaseSync(':memory:')
       // Worker threads inherit the launch flags of the prepared process.
       await new Promise((resolve,reject)=>new Worker(new URL('data:text/javascript,import{parentPort}from"node:worker_threads";parentPort.postMessage(1)')).once('message',resolve).once('error',reject))
       http.createServer((req,res)=>res.end(db.prepare('select 99 as value').get().value.toString())).listen(+process.env.PORT,'127.0.0.1')
      `
              : `import os,sys,fastapi,uvicorn
if __name__ != '__main__' or sys.argv != ['notes.py'] or __file__ != '/tmp/potty-app/notes.py':
    raise RuntimeError('wrong entry')
if sys.modules['__main__'].__dict__ is not globals() or 'sqlite3' in globals():
    raise RuntimeError('wrong module')
open('/tmp/already-ran','w').write('yes')
api=fastapi.FastAPI()
@api.get('/api/test')
async def test():
    return 99
uvicorn.run(api,host='127.0.0.1',port=int(os.environ['PORT']))`
          await installReview(
            vm,
            [
              {
                path: 'server/' + target.entry,
                bytes: new TextEncoder().encode(source),
              },
            ],
            true,
          )
          const forbidden = await vm.exec('/bin/sh', [
            '-c',
            'test ! -f /tmp/already-ran',
          ])
          assert.equal(forbidden.exitCode, 0)
          const start = performance.now()
          const s = await runServices(vm, manifest, false, { prepared: ready })
          assert.equal(
            await (await vm.fetch('http://localhost:3000/api/test')).text(),
            '99',
          )
          console.log(
            runtime,
            'prepared service launch through API',
            Math.round(performance.now() - start),
            'ms',
          )
          assert.equal(s.pids.get('api'), ready.pid)
          const done = await vm.exec('/bin/sh', [
            '-ec',
            'test -f /tmp/already-ran; test ! -s /tmp/potty-preload.mjs; test ! -e /tmp/potty-ready; test ! -e /tmp/potty-activate',
          ])
          assert.equal(done.exitCode, 0)
          const snap = await vm.snapshot()
          await vm.stop()
          const restored = await createKernel({
            kernel,
            distro,
            worker: false,
            cpus: 1,
            memoryMiB: 384,
            restore: snap,
          })
          try {
            assert.equal(
              await (
                await restored.fetch('http://localhost:3000/api/test')
              ).text(),
              '99',
            )
          } finally {
            await restored.stop()
          }
        } finally {
          await vm.stop()
        }
      },
    )
  }
