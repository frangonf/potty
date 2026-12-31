import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import {
  createKernel,
  encodeSnapshot,
  decodeSnapshot,
  type KernelHandle,
  type Pty,
} from 'unkernel/web'
import { loadWasm } from '../dist/runtime/packages/sidecar/vt.mjs'
import { WorkFiles } from '../dist/runtime/packages/session/work-files.mjs'
import { reduceFilter as reduce } from '../dist/runtime/packages/session/reduce.mjs'
import * as inputs from '../dist/runtime/packages/protocol/files.mjs'
import type { CreateTerminal, Terminal } from '../packages/sidecar/src/types.ts'
import type { Snapshot } from '../packages/protocol/src/index.ts'
import type { WorkFile } from '../packages/protocol/src/files.ts'

const reduceFilter =
  reduce as typeof import('../packages/session/src/reduce.ts').reduceFilter
const { GUEST_BUILD, runtimeFiles } =
  inputs as typeof import('../packages/protocol/src/files.ts')

type Checkpoint = {
  ordinal: number
  image: Uint8Array
  files: WorkFile[]
  output: Uint8Array
  digest: string
}

const maxEntries = 3
const maxBytes = 64 * 1024 * 1024
const bytes = (files: WorkFile[]) =>
  files.reduce(
    (sum, file) =>
      sum + Buffer.byteLength(file.path) + file.bytes.buffer.byteLength,
    0,
  )
function size(item: Checkpoint) {
  return (
    item.image.buffer.byteLength +
    item.output.buffer.byteLength +
    bytes(item.files) +
    Buffer.byteLength(item.digest)
  )
}

// Count retained payload separately from VM working memory and GC overhead.
// Reject oversize saves before releasing a single previous checkpoint.
export function history(budget = maxBytes) {
  const saved = new Map<number, Checkpoint>()
  let latest = 0,
    retainedBytes = 0
  return {
    put(item: Checkpoint) {
      if (item.ordinal <= latest) throw Error('Invalid command order')
      const n = size(item)
      if (n > budget) throw Error('Checkpoint exceeds budget')
      let evicted = 0
      while (saved.size >= maxEntries || retainedBytes + n > budget) {
        const first = saved.values().next().value!
        saved.delete(first.ordinal)
        retainedBytes -= size(first)
        evicted++
      }
      saved.set(item.ordinal, item)
      latest = item.ordinal
      retainedBytes += n
      return { retainedBytes, count: saved.size, evicted }
    },
    get(ordinal: number) {
      const item = saved.get(ordinal)
      if (!item) throw Error('Checkpoint evicted or unavailable')
      return item
    },
  }
}

// Replaying the same bytes observes the markers at a different wall time.
// Keep the full cell grid, modes, command order, statuses and file contents.
export function stateDigest(frame: Snapshot, files: WorkFile[]) {
  const commands = frame.commands?.map(({ ordinal, exitCode, outcome }) => ({
    ordinal,
    exitCode,
    outcome,
  }))
  return createHash('sha256')
    .update(
      JSON.stringify([
        { ...frame, commands },
        files.map(({ path, bytes }) => [path, Array.from(bytes)]),
      ]),
    )
    .digest('hex')
}

// Greedily drop whole blocks, then single inputs. Every accepted change must
// have reproduced the original failure in a fresh guest.
export async function reduceInputs<T>(
  steps: readonly T[],
  reproduces: (candidate: T[]) => Promise<boolean>,
) {
  let kept = steps.slice()
  for (let n = 2 ** Math.floor(Math.log2(kept.length)); n >= 1; n /= 2) {
    for (let i = 0; i + n <= kept.length;) {
      const candidate = kept.slice(0, i).concat(kept.slice(i + n))
      if (await reproduces(candidate)) kept = candidate
      else i += n
    }
  }
  return kept
}

// Every PTY input selects a fixed shell operation. No command, file bytes,
// disk or snapshot can be supplied from outside this synthetic experiment.
const program = String.raw`
stty -echo || exit 127
printf 'READY\n'
while IFS= read -r op; do
  [ "$op" = finish ] && exit "$status"
  printf '\033]133;C\007'
  case "$op" in
    location) pwd ;;
    label) read label < note.txt ;;
    counter) count=40 ;;
    setup) echo guest > /tmp/marker ;;
    note) echo "$label $count" > trace.txt ;;
    display) cat trace.txt ;;
    style) printf '\033[1;34mfixture\033[0m\n' ;;
    filter) sh filter.sh input.txt > result.txt ;;
    change) echo changed > trace.txt && echo changed > /tmp/marker ;;
    check) test -s result.txt && ! grep -q '^$' result.txt ;;
    left|right)
      [ "$PWD" = /work ] && [ "$label" = demo ] && [ "$count" = 40 ] &&
        [ "$(cat /tmp/marker)" = guest ] && [ "$(cat trace.txt)" = 'demo 40' ] || exit 126
      if [ "$op" = left ]; then step=2; else step=3; fi
      count=$((count + step))
      echo "$count" > trace.txt && echo "$count" > /tmp/marker && echo "$count" ;;
    repair) awk '{print $2}' input.txt > result.txt ;;
    *) exit 127 ;;
  esac
  status=$?
  printf '\033]133;D;%d\007' "$status"
done
`
const steps = [
  'location',
  'label',
  'counter',
  'setup',
  'note',
  'display',
  'style',
  'filter',
  'change',
  'check',
] as const
type Input = (typeof steps)[number] | 'left' | 'right' | 'repair'
const file = (path: string, text: string) => ({
  path,
  bytes: new TextEncoder().encode(text),
})
const recipe = [
  file('filter.sh', 'cut -d " " -f2 "$1"\n'),
  file('input.txt', '1 a\n2  b\n3 c\n'),
  file('expected.txt', 'a\nb\nc\n'),
]
const seed = [...runtimeFiles('filter', recipe), file('note.txt', 'demo\n')]
const grid = { cols: 80, rows: 24 }
const elapsed = (start: number) => Math.round(performance.now() - start)
function memory() {
  const { rss, heapUsed, arrayBuffers } = process.memoryUsage()
  return {
    rssKiB: Math.round(rss / 1024),
    heapKiB: Math.round(heapUsed / 1024),
    arrayBuffersKiB: Math.round(arrayBuffers / 1024),
  }
}

async function capture(
  vm: KernelHandle,
  tty: Pty,
  select: () => WorkFile[],
  output: Uint8Array,
  frame: Snapshot,
  store: ReturnType<typeof history>,
) {
  const started = performance.now()
  const ordinal = frame.commands!.at(-1)!.ordinal
  let item: Checkpoint | undefined
  await vm.snapshot({
    commit(snapshot) {
      // The kernel has parked every task. Copy the mount too, as the
      // snapshot contains only the connection to it. No writable disks.
      assert.equal(snapshot.disks.length, 0)
      assert.equal(snapshot.devices.network, undefined)
      assert.equal(snapshot.ttys?.length, 1)
      assert.equal(snapshot.ttys[0]?.pid, tty.pid)
      assert.equal(snapshot.ttys[0]?.id, tty.sessionId)
      const files = select()
      item = {
        ordinal,
        image: encodeSnapshot(snapshot),
        files,
        output: new Uint8Array(output),
        digest: stateDigest(frame, files),
      }
    },
    hold: () => 'continue',
  })
  assert.ok(item)
  const stats = store.put(item)
  return {
    ordinal,
    saveMs: elapsed(started),
    imageBytes: item.image.byteLength,
    payloadBytes: size(item),
    ...stats,
    ...memory(),
  }
}

async function boundary(
  terminal: Terminal,
  read: () => Promise<boolean>,
  ordinal: number,
) {
  while (await read()) {
    const frame = terminal.snapshot()
    const last = frame.commands?.at(-1)
    if (!last || last.ordinal < ordinal || last.outcome === 'running') continue
    assert.equal(last.ordinal, ordinal)
    assert.ok(last.exitCode !== null)
    return { frame, status: last.exitCode }
  }
  throw Error('Missing command boundary')
}

async function experiment() {
  const kernel = readFileSync(
    new URL(import.meta.resolve('unkernel/unkernel.wasm')),
  )
  assert.equal(createHash('sha256').update(kernel).digest('hex'), GUEST_BUILD)
  const config = { kernel, cpus: 1, memoryMiB: 192, worker: false as const }
  const create = (await loadWasm()).createTerminal as CreateTerminal
  const checkpoints = history()
  const samples: object[] = []

  async function run(
    actions: readonly Input[],
    source: WorkFile[] | Checkpoint,
    save = false,
  ) {
    const start = performance.now()
    const saved = Array.isArray(source) ? undefined : source
    const files = Array.isArray(source) ? source : source.files
    const restore = saved && decodeSnapshot(saved.image)
    const fs = new WorkFiles(
      files.map(({ path, bytes }) => ({
        path,
        bytes: bytes.slice(),
      })),
    )
    assert.ok(!fs.exists('/expected.txt'))
    const select = (): WorkFile[] => fs.select(fs.list().sort())
    const vm = await createKernel({
      ...config,
      restore,
      mounts: restore ? { '/work': { fs, inodes: 'path' } } : undefined,
    })
    let dispose: (() => void) | undefined
    try {
      const terminal = create({ ...grid, scrollbackLimit: 0 })
      dispose = () => terminal.dispose()
      assert.equal(vm.stats().net, undefined)
      if (!restore) await vm.mount('/work', fs, { inodes: 'path' })
      const tty = restore
        ? await vm.attach(restore.ttys![0]!, { replay: false })
        : await vm.spawn('/bin/sh', ['-c', program], {
            ...grid,
            cwd: '/work',
            detachable: true,
          })
      const reader = tty.output.getReader()
      let output = Buffer.from(saved?.output ?? [])
      const read = async () => {
        const { value, done } = await reader.read()
        if (done) return false
        assert.ok(
          output.byteLength + value.byteLength <= 65536,
          'Output exceeds replay budget',
        )
        output = Buffer.concat([output, value])
        terminal.feed(value)
        assert.equal(
          terminal.readReplies().length,
          0,
          'Unexpected query in fixture',
        )
        return true
      }
      let ordinal = saved?.ordinal ?? 0
      if (saved) {
        terminal.feed(output)
        assert.equal(terminal.readReplies().length, 0)
        assert.equal(
          stateDigest(terminal.snapshot(), select()),
          saved.digest,
          'Restored state differs',
        )
      } else {
        assert.ok(tty.sessionId)
        while (!output.includes('READY'))
          assert.ok(await read(), 'Guest did not start')
      }
      const readyMs = elapsed(start)
      const readyMemory = memory()
      let firstCommandMs = 0
      let code = 0
      for (const action of actions) {
        await tty.write(action + '\n')
        const { frame, status } = await boundary(terminal, read, ++ordinal)
        code = status
        if (action !== 'check')
          assert.equal(code, 0, 'Unexpected failure before comparison')
        if (action === 'left' || action === 'right') {
          const value = action === 'left' ? '42' : '43'
          assert.ok(frame.visibleLines.some((line) => line.text === value))
        }
        if (!firstCommandMs) firstCommandMs = elapsed(start)
        if (save) {
          const sample = await capture(
            vm,
            tty,
            select,
            output,
            frame,
            checkpoints,
          )
          // Optional diagnostic with node --expose-gc. Give the raw snapshot
          // a chance to become unreachable before measuring retained memory.
          if (globalThis.gc) {
            await setImmediate()
            globalThis.gc()
            samples.push({ ...sample, afterGc: memory() })
          } else {
            samples.push(sample)
          }
        }
      }
      // A marker alone never constitutes an execution result.
      await tty.write('finish\n')
      while (await read()) {}
      const end = await tty.ended
      assert.ok(
        end.type === 'exit' && end.code === code,
        'Shell exit disagrees with last boundary',
      )
      return {
        readyMs,
        readyMemory,
        firstCommandMs,
        code,
        pid: tty.pid,
        actual: fs.exists('/result.txt')
          ? fs.readFile('/result.txt')
          : undefined,
        trace: fs.exists('/trace.txt') ? fs.readText('/trace.txt') : undefined,
      }
    } finally {
      dispose?.()
      await vm.stop()
    }
  }

  const original = await run(steps, seed, true)
  assert.equal(samples.length, 10)
  assert.equal(original.code, 1)
  assert.ok(original.actual)
  assert.equal(original.trace, 'changed\n')
  assert.throws(() => checkpoints.get(7), /evicted/)
  const fork = checkpoints.get(8)
  const restores = []
  for (const branch of ['left', 'right'] as const) {
    const fixed = branch === 'left'
    const result = await run(
      fixed ? [branch, 'repair', 'check'] : [branch, 'check'],
      fork,
    )
    assert.equal(result.pid, original.pid)
    assert.equal(result.code, fixed ? 0 : 1)
    assert.equal(result.trace, fixed ? '42\n' : '43\n')
    assert.deepEqual(result.actual, fixed ? recipe[2]!.bytes : original.actual)
    restores.push({
      readyMs: result.readyMs,
      firstCommandMs: result.firstCommandMs,
      code: result.code,
      ...result.readyMemory,
    })
  }
  // An absent result also fails the shell check. Require the exact output
  // to reject that false positive when removing blocks of PTY inputs.
  const actual = Buffer.from(original.actual)
  assert.ok(actual.equals(Buffer.from('a\n\nc\n')))
  let commandTrials = 0
  const kept = await reduceInputs(steps.slice(0, -1), async (inputs) => {
    commandTrials++
    const candidate = await run([...inputs, 'check'], seed)
    return (
      candidate.code === original.code &&
      !!candidate.actual &&
      actual.equals(candidate.actual)
    )
  })
  assert.deepEqual(kept, ['filter'])
  const reduced = await reduceFilter(recipe, actual, async (files) => {
    const result = await run(kept, runtimeFiles('filter', files))
    assert.ok(result.actual)
    return { exitCode: result.code, stdout: result.actual }
  })
  assert.ok(reduced)
  const remaining = runtimeFiles('filter', reduced.files)
  const minimal: Input[] = [...kept, 'check']
  assert.ok(Buffer.from(remaining[1]!.bytes).equals(Buffer.from('2  b\n')))
  for (let i = 0; i < 2; i++) {
    const repeated = await run(minimal, remaining)
    assert.equal(repeated.code, original.code)
    assert.deepEqual(repeated.actual, reduced.result.stdout)
  }
  const control = await run(minimal, [
    remaining[0]!,
    file('input.txt', '2 b\n'),
  ])
  assert.equal(control.code, 0)
  assert.deepEqual(control.actual, reduced.files[2]!.bytes)
  const reduction = {
    commandTrials,
    fileTrials: reduced.runs,
    confirmations: 2,
    original: {
      commands: steps.length,
      files: seed.length,
      bytes: bytes(seed),
      code: original.code,
    },
    reduced: {
      commands: minimal.length,
      files: remaining.length,
      bytes: bytes(remaining),
      code: original.code,
    },
    correctedCode: control.code,
  }
  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    guestMemoryMiB: config.memoryMiB,
    grid,
    bootMs: original.readyMs,
    ready: original.readyMemory,
    maxEntries,
    maxBytes,
    samples,
    restores,
    reduction,
    peakRssKiB: process.resourceUsage().maxRSS,
  }
}

if (import.meta.main) {
  assert.equal(process.argv.length, 2, 'This experiment takes no arguments')
  const timer = setTimeout(() => {
    throw Error('Synthetic guest timed out')
  }, 60000)
  try {
    console.log(JSON.stringify(await experiment(), null, 2))
  } finally {
    clearTimeout(timer)
  }
}
