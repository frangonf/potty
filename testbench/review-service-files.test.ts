// The selected file editor and log readers run as the guest user. These
// tests use synthetic files only, never host shell scripts or host mounts.
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { hash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { BaseDisk, createKernel, type KernelHandle } from 'unkernel/web'
import { GUEST_BUILD } from '../packages/protocol/src/files.ts'
import { reviewManifest } from '../packages/protocol/src/review.ts'
import {
  installReview,
  reviewFiles,
  runServices,
} from '../packages/session/src/review-runtime.ts'
import { startStandby } from '../packages/session/src/review-standby.ts'
import {
  launchLogged,
  followLog,
  logDiagnostic,
} from '../packages/session/src/review-output.ts'
import { trustedImage } from '../packaging/review-images.mjs'

const target = {
  runtime: 'node',
  memoryMiB: 384,
  service: 'api',
  port: 3000,
  entry: 'server.mjs',
} as const
const manifest = reviewManifest({
  version: 1,
  runtime: 'node',
  services: {
    api: {
      port: 3000,
      argv: ['/usr/local/bin/node', 'server.mjs'],
      paths: ['/api'],
      health: '/ready',
    },
  },
  preview: { service: 'api' },
  editable: ['dir/nested/file.bin'],
})
const encode = (input: string) => new TextEncoder().encode(input)
test('a project cannot select command options as editable paths', () => {
  for (const name of ['-', '-n', 'dir/--help', 'dir/../name'])
    assert.throws(
      () => reviewManifest({ ...manifest, editable: [name] }),
      /relative names/i,
    )
})

async function guest(t: TestContext) {
  const { image, profile } = trustedImage('node')
  const kernel = readFileSync(
    new URL(import.meta.resolve('unkernel/unkernel.wasm')),
  )
  assert.equal(hash('sha256', kernel), GUEST_BUILD)
  const machine = {
    kernel,
    cpus: 1,
    worker: false,
    memoryMiB: 384,
    distro: new BaseDisk({
      identity: profile.sha256,
      size: image.length,
      read: (offset, n) => image.subarray(offset, offset + n),
    }),
  } as const
  let vm = await createKernel(machine)
  t.after(async () => {
    await vm.stop()
  })
  return {
    vm,
    async reset(snapshot: Awaited<ReturnType<typeof vm.snapshot>>) {
      await vm.stop()
      vm = await createKernel({ ...machine, restore: snapshot })
      return vm
    },
  }
}
async function shell(vm: KernelHandle, script: string, ...args: string[]) {
  const result = await vm.exec('/bin/sh', ['-ec', script, 'fixture', ...args], {
    maxBuffer: 8192,
    signal: AbortSignal.timeout(7000),
  })
  assert.equal(result.exitCode, 0, result.stderr)
  return result.stdout.trim()
}

async function eventually(
  vm: KernelHandle,
  condition: string,
  ...args: string[]
) {
  for (let i = 0; i < 80; i++) {
    if (
      (await shell(
        vm,
        'if ' + condition + '; then echo ready; fi',
        ...args,
      )) === 'ready'
    )
      return
    await delay(50)
  }
  assert.fail('Timed out waiting for ' + condition)
}

if (process.env.POTTY_REVIEW_VM_TEST === '1') {
  test(
    'selected files round-trip bytes and reject redirects in any path component',
    { timeout: 60000 },
    async (t) => {
      const { vm } = await guest(t)
      const path = manifest.editable[0]!
      await installReview(vm, [
        { path: 'server/' + path, bytes: encode('Hello') },
      ])
      const owner = reviewFiles(vm, manifest)
      const original = Uint8Array.of(...encode('世界 ☃'), 0, 255, 1, 2, 127)
      await owner.write(path, original)
      assert.deepEqual((await owner.files())[0]!.bytes, original)
      await owner.write(path, new Uint8Array())
      assert.equal((await owner.files())[0]!.bytes.length, 0)
      const root = '/tmp/potty-app'
      const edit = (command: string) => shell(vm, 'cd "$1"; ' + command, root)
      // Saving a script must not remove its executable bit.
      await edit('chmod 755 dir/nested/file.bin')
      await owner.write(path, original)
      assert.equal(await edit('stat -c %a dir/nested/file.bin'), '755')
      await edit('head -c 1048577 /dev/zero > dir/nested/file.bin')
      await assert.rejects(owner.files())
      await edit(
        'mkdir /tmp/other; echo untouched >/tmp/other/file.bin; echo data > ./-n',
      )
      // A defensive read still passes a filename if an internal caller skips
      // manifest validation. Public editable selections reject "-n" above.
      const odd = reviewFiles(vm, { ...manifest, editable: ['-n'] })
      assert.equal(
        new TextDecoder().decode((await odd.files())[0]!.bytes),
        'data\n',
      )
      const denied = async () => {
        await assert.rejects(owner.files())
        await assert.rejects(owner.write(path, original))
        assert.equal(await shell(vm, 'cat /tmp/other/file.bin'), 'untouched')
      }
      for (const replace of [
        'ln -s /tmp/other/file.bin dir/nested/file.bin',
        'ln /tmp/other/file.bin dir/nested/file.bin',
        'mkdir dir/nested/file.bin',
        'mkfifo dir/nested/file.bin',
      ]) {
        await edit('rm -rf dir/nested/file.bin; ' + replace)
        await denied()
      }
      await edit('rm -rf dir/nested; ln -s /tmp/other dir/nested')
      await denied()
      await edit(
        'rm dir/nested; mkdir dir/nested; echo ok > dir/nested/file.bin; mv dir actual; ln -s actual dir',
      )
      await denied()
      await edit(
        'rm dir; mv actual dir; cd /tmp; mv potty-app actual; ln -s actual potty-app',
      )
      await denied()
      assert.equal(await shell(vm, 'cat /tmp/actual/dir/nested/file.bin'), 'ok')
    },
  )

  test(
    'an uninterrupted four MiB stream rolls over, then sleeps without polling for more bytes',
    { timeout: 30000 },
    async (t) => {
      const { vm } = await guest(t)
      const log = '/tmp/stream.log'
      const pid = await shell(
        vm,
        'log=$1; shift\n' + launchLogged + '\necho "$pid"',
        log,
        '/bin/sh',
        '-ec',
        'head -c 4194304 /dev/zero; seq 350; exec sleep 30',
      )
      assert.match(pid, /^[1-9][0-9]+$/)
      await eventually(vm, 'tail -c 8 "$1" | grep -q 350', log)
      assert.equal(
        await shell(vm, 'stat -c %s "$1.previous" "$1"', log),
        '65536\n1292',
      )
      assert.match(
        await shell(
          vm,
          'ps -o pgid,stat,comm | awk -v id="$1" \'$1==id && $3=="dd" {print $2}\'',
          pid,
        ),
        /^S/,
      )
      await shell(
        vm,
        'setsid /bin/sh -c "$1" view "$2" >/tmp/live </dev/null 2>/dev/null &',
        followLog,
        log,
      )
      await eventually(vm, 'grep -q 350 /tmp/live')
      assert.equal(
        await shell(vm, 'cat /tmp/live'),
        Array.from({ length: 100 }, (_, i) => 251 + i).join('\n'),
      )
      await shell(vm, 'kill -TERM "-$1"', pid)
      await eventually(vm, '! kill -0 "-$1" 2>/dev/null', pid)
    },
  )

  const server = `
  import {createServer} from 'node:http'
  import {writeSync} from 'node:fs'
  writeSync(1,'hello 世界\\n')
  writeSync(2,'unicode stderr 🦀\\n')
  createServer(async (req,res)=>{
    if(req.url==='/burst'){
      const data=Buffer.alloc(1024*1024+53,97)
      await new Promise(resolve=>process.stdout.write(data,resolve))
      writeSync(2,Buffer.from([0,255,1,10]))
      writeSync(1,'last 🦀\\n')
    }
    if(req.url==='/tick') writeSync(2,'after rotation '+process.pid+'\\n')
    res.end(String(process.pid))
  }).listen(Number(process.env.PORT),'127.0.0.1')
`
  test(
    'prepared and supervised services retain a bounded log and live subscribers follow restart and reset',
    { timeout: 120000 },
    async (t) => {
      const machine = await guest(t)
      let vm = machine.vm
      const command = await vm.exec(
        '/bin/sh',
        [
          '-c',
          'log=$1; shift\n' + launchLogged + '\necho "$pid"; wait "$pid"',
          'probe',
          '/tmp/exit.log',
          '/bin/sh',
          '-c',
          'echo $$; exit 23',
        ],
        { signal: AbortSignal.timeout(5000) },
      )
      assert.equal(command.exitCode, 23)
      await eventually(
        vm,
        'test "$(cat /tmp/exit.log)" = "$1"',
        command.stdout.trim(),
      )
      const prepared = await startStandby(vm, target)
      await installReview(
        vm,
        [
          { path: 'server/server.mjs', bytes: encode(server) },
          { path: 'server/dir/nested/file.bin', bytes: encode('ok') },
        ],
        true,
      )
      const owner = await runServices(vm, manifest, false, { prepared })
      const get = async (path: string) =>
        Number(
          await (
            await vm.fetch('http://localhost:3000/' + path, {
              signal: AbortSignal.timeout(20000),
            })
          ).text(),
        )
      assert.equal(await get('ready'), prepared.pid)
      const log = '/tmp/potty-api.log'
      const read = (command: string) => shell(vm, command, log)
      const waitFor = (condition: string) => eventually(vm, condition, log)
      const verifyTail = async () => {
        await waitFor('tail -c 64 "$1" | grep -q "last 🦀"')
        const size = Number(await read('stat -c %s "$1"'))
        assert(size <= 65536, 'oversized current log ' + size)
        assert.equal(await read('stat -c %s "$1.previous"'), '65536')
        const result = await vm.exec(
          '/bin/sh',
          ['-ec', logDiagnostic, 'read', log],
          { encoding: 'buffer', maxBuffer: 2048 },
        )
        assert.equal(result.stdout.length, 1024)
        assert.deepEqual(
          result.stdout.slice(-14),
          Uint8Array.of(0, 255, 1, 10, ...encode('last 🦀\n')),
        )
      }
      const tick = async () => {
        const pid = await get('tick')
        await waitFor('grep -q "after rotation ' + pid + '" /tmp/subscriber')
      }
      assert.match(
        await read('tail -c 100 "$1"'),
        /hello 世界\nunicode stderr 🦀/,
      )
      assert.equal(
        await read(
          'test ! -e "$1.pipe"; awk \'{print $5}\' /proc/' +
            prepared.pid +
            '/stat',
        ),
        String(prepared.pid),
      )
      const snapshot = await vm.snapshot()
      await get('burst')
      await verifyTail()
      await shell(
        vm,
        'setsid /bin/sh -c "$1" view "$2" >/tmp/subscriber 2>/dev/null </dev/null &',
        followLog,
        log,
      )
      await waitFor('grep -q "last 🦀" /tmp/subscriber')
      assert.equal(await read('stat -c %s /tmp/subscriber'), '65536')
      await tick()
      await owner.restart('api')
      assert.notEqual(await get('ready'), prepared.pid)
      await waitFor('! kill -0 "-' + prepared.pid + '" 2>/dev/null')
      await tick()
      await get('burst')
      await verifyTail()
      const sent = Number(await read('stat -c %s /tmp/subscriber'))
      await get('tick')
      await waitFor(
        'test "$(stat -c %s /tmp/subscriber)" -gt ' +
          sent +
          ' && tail -c 100 /tmp/subscriber | grep -q "after rotation"',
      )
      vm = await machine.reset(snapshot)
      assert.equal(await get('ready'), prepared.pid)
      await get('tick')
      await waitFor('grep -q "after rotation" "$1"')
      assert.equal(
        await read(
          'test ! -e /tmp/subscriber; test ! -e "$1.previous"; echo restored',
        ),
        'restored',
      )
    },
  )
}
