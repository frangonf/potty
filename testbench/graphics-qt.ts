// Exercise Qt's ARM64 Linux framebuffer backend without the browser UI.
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { BaseDisk, BTN_LEFT, createKernel, domCodeToLinux } from 'unkernel'
import {
  IMAGE_BLOCK,
  IMAGE_REQUEST,
} from '../packages/session/src/app-limits.ts'

const base = process.env.POTTY_GRAPHICS
if (!base) throw Error('Set POTTY_GRAPHICS with nix/graphics.nix --arg qt true')
const image = readFileSync(join(base, 'qt.erofs'))
const identity = hash('sha256', image)
const blocks = new Map<number, number>()
const distro = new BaseDisk({
  size: image.length,
  identity,
  read(offset, length) {
    for (let i = offset; i < offset + length; i += IMAGE_BLOCK)
      if (!blocks.has(i)) blocks.set(i, blocks.size)
    return image.subarray(offset, offset + length)
  },
})

// Trace only the fixed offline calculator. Merge nearby 4 KiB reads while
// preserving the order in which the guest first needed each range.
function profile() {
  const runs: { start: number; end: number; order: number }[] = []
  for (const [offset, order] of [...blocks].sort(([a], [b]) => a - b)) {
    const last = runs.at(-1),
      end = offset + IMAGE_BLOCK
    if (
      last &&
      offset - last.end <= 32768 &&
      end - last.start <= IMAGE_REQUEST
    ) {
      last.end = end
      last.order = Math.min(last.order, order)
    } else runs.push({ start: offset, end, order })
  }
  const ranges = runs
    .sort((a, b) => a.order - b.order)
    .map(({ start, end }) => [start, end - start] as const)
  assert.ok(ranges.length <= 512)
  assert.ok(ranges.reduce((n, [, size]) => n + size, 0) <= 64 * 1024 * 1024)
  return { sha256: identity, bytes: image.length, ranges }
}
const start = performance.now()
const vm = await createKernel({
  worker: false,
  distro,
  memoryMiB: 384,
  cpus: 1,
  display: { width: 480, height: 270 },
})
try {
  const stage = await vm.exec('/bin/sh', ['-c', 'cat > /tmp/Calculator.qml'], {
    input: readFileSync('examples/graphics/Calculator.qml'),
  })
  assert.equal(stage.exitCode, 0)
  const app = await vm.spawn('/usr/local/bin/calculator', [], { pty: false })
  let log = ''
  const output = new WritableStream<Uint8Array>({
    write(bytes) {
      log = (log + new TextDecoder().decode(bytes)).slice(-2048)
    },
  })
  const finished = Promise.all([
    app.stdout.cancel(),
    app.stderr.pipeTo(output),
    app.ended,
  ])
  async function expect(value: string) {
    const limit = performance.now() + 20000
    while (!log.includes('display=' + value + '\n')) {
      if (app.exitCode !== null || performance.now() >= limit)
        throw Error('Missing Qt output ' + value + ' ' + log)
      await wait(50)
    }
    log = ''
  }
  await expect('0')
  const readyMs = Math.round(performance.now() - start)
  assert.ok(vm.evdev?.keyboardOpen)
  assert.ok(vm.evdev.tabletOpen)
  const initial = vm.frame()
  assert.equal(initial?.width, 480)
  assert.equal(initial.height, 270)
  const input = vm.evdev
  function type(...keys: string[]) {
    for (const key of keys) {
      const code = domCodeToLinux(key)!
      assert.ok(input.key(code, true))
      assert.ok(input.key(code, false))
    }
  }
  async function tap(...keys: [number, number][]) {
    for (const [col, row] of keys) {
      input.moveTo(0.4 + (col + 0.5) * 0.15, (row + 0.5) * 0.2)
      input.tabletButton(BTN_LEFT, true)
      input.tabletButton(BTN_LEFT, false)
      await wait(40)
    }
  }
  type('Digit6', 'NumpadMultiply', 'Digit7', 'Enter')
  await expect('42')
  assert.notEqual(
    hash('sha256', vm.frame()!.data),
    hash('sha256', initial.data),
  )
  await tap([0, 0])
  await expect('0')
  await tap([0, 3], [3, 3], [1, 3], [3, 4])
  await expect('3')
  // 3 + 50% is a relative increase. Change sign and multiply by two.
  await tap([3, 3], [1, 2], [1, 4], [2, 0], [3, 4])
  await expect('4.5')
  await tap([1, 0])
  await expect('-4.5')
  type('NumpadMultiply', 'Digit2', 'Enter')
  await expect('-9')
  await app.close()
  await finished
  console.log(
    JSON.stringify(
      process.argv.includes('--profile')
        ? profile()
        : { readyMs, bytes: image.length },
    ),
  )
} finally {
  await vm.stop()
}
