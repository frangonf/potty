// The Node and Chromium probes use the same fixed shell, PTY and history.
// Neither probe accepts input from a project or serializes a checkpoint to disk.
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import {
  createKernel,
  encodeSnapshot,
  decodeSnapshot,
  type KernelHandle,
  type Pty,
} from 'unkernel/web'
import { WorkFiles } from '../dist/runtime/packages/session/work-files.mjs'
import * as inputs from '../dist/runtime/packages/protocol/files.mjs'
import type { CreateTerminal, Terminal } from '../packages/sidecar/src/types.ts'
import type { Snapshot } from '../packages/protocol/src/index.ts'
import type { WorkFile } from '../packages/protocol/src/files.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
function ensure(
  condition: unknown,
  reason = 'Unexpected guest state',
): asserts condition {
  if (!condition) throw Error(reason)
}

const writes = ['writer 1', 'writer 2', 'writer 3']
const notices = ['notice 1', 'notice 2', 'notice 3']
const trace = writes.join('\n') + '\n'

export function writerCaughtUp(
  file: Uint8Array,
  lines: string[],
  both = false,
) {
  const expected = both ? [...writes, ...notices] : writes
  return (
    decoder.decode(file) === trace &&
    lines.filter((line) => /^(writer|notice) /.test(line)).join('\n') ===
      expected.join('\n')
  )
}

// Arm exactly one read while parking and hand that same promise back to
// the normal reader. This covers bytes delivered to the stream. It cannot
// prove there are no bytes still inside the guest or in transport.
export function watchOutput(reader: ReadableStreamDefaultReader<Uint8Array>) {
  let next: ReturnType<typeof reader.read> | undefined
  let pending = false
  function peek() {
    if (!next) {
      next = reader.read()
      const settled = () => {
        pending = true
      }
      next.then(settled, settled)
    }
    return next
  }
  return {
    peek,
    pending: () => pending,
    async read() {
      const result = await peek()
      next = undefined
      pending = false
      return result
    },
  }
}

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
export const bytes = (files: WorkFile[]) =>
  files.reduce(
    (sum, file) =>
      sum + encoder.encode(file.path).byteLength + file.bytes.buffer.byteLength,
    0,
  )
function size(item: Checkpoint) {
  return (
    item.image.buffer.byteLength +
    item.output.buffer.byteLength +
    bytes(item.files) +
    encoder.encode(item.digest).byteLength
  )
}

// Count retained payload separately from VM working memory and GC overhead.
// Reject oversize saves before releasing a single previous checkpoint.
export function history(budget = maxBytes) {
  const saved = new Map<number, Checkpoint>()
  let latest = 0,
    retainedBytes = 0
  return {
    put(item: Checkpoint, boundaryDigest = item.digest, unread = false) {
      // Discard a stale boundary without displacing earlier history.
      if (item.digest !== boundaryDigest || unread) return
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
    has: (ordinal: number) => saved.has(ordinal),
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
  return bytesToHex(
    sha256(
      encoder.encode(
        JSON.stringify([
          { ...frame, commands },
          files.map(({ path, bytes }) => [path, Array.from(bytes)]),
        ]),
      ),
    ),
  )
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
    writer|notice)
      mkfifo "/tmp/$op" || exit 127
      (
        read go < "/tmp/$op" || exit 127
        for i in 1 2 3; do
          echo "$op $i"
          [ "$op" = notice ] || echo "$op $i" >> writer.txt
        done
      ) &
      writer=$! ;;
    join|drain) wait "$writer" ;;
    confirm) test "$(wc -l < writer.txt)" -eq 3 ;;
    repair) awk '{print $2}' input.txt > result.txt ;;
    *) exit 127 ;;
  esac
  status=$?
  printf '\033]133;D;%d\007' "$status"
  if [ "$op" = writer ] || [ "$op" = notice ]; then
    read release && [ "$release" = release ] && echo go > "/tmp/$op" || exit 127
  fi
done
`
export const steps = [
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
type Input =
  | (typeof steps)[number]
  | 'left'
  | 'right'
  | 'repair'
  | 'writer'
  | 'notice'
  | 'join'
  | 'drain'
  | 'confirm'
export const file = (path: string, text: string) => ({
  path,
  bytes: encoder.encode(text),
})
export const recipe = [
  file('filter.sh', 'cut -d " " -f2 "$1"\n'),
  file('input.txt', '1 a\n2  b\n3 c\n'),
  file('expected.txt', 'a\nb\nc\n'),
]
export const seed = [
  ...runtimeFiles('filter', recipe),
  file('note.txt', 'demo\n'),
]
const grid = { cols: 80, rows: 24 }
const elapsed = (start: number) => Math.round(performance.now() - start)
async function capture(
  vm: KernelHandle,
  tty: Pty,
  select: () => WorkFile[],
  output: Uint8Array,
  frame: Snapshot,
  store: ReturnType<typeof history>,
  boundary: { digest: string; pending(): boolean; started: number },
) {
  const ordinal = frame.commands!.at(-1)!.ordinal
  let item: Checkpoint | undefined
  let unread = false
  await vm.snapshot({
    commit(snapshot) {
      // The kernel has parked every task. Copy the mount too, as the
      // snapshot contains only the connection to it. No writable disks.
      ensure(snapshot.disks.length === 0)
      ensure(snapshot.devices.network === undefined)
      ensure(snapshot.ttys?.length === 1)
      ensure(snapshot.ttys[0]?.pid === tty.pid)
      ensure(snapshot.ttys[0]?.id === tty.sessionId)
      const files = select()
      unread = boundary.pending()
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
  ensure(item)
  const stats = store.put(item, boundary.digest, unread)
  if (!stats)
    return {
      ordinal,
      skipped: item.digest !== boundary.digest ? 'files' : 'output',
    }
  return {
    ordinal,
    saveMs: elapsed(boundary.started),
    imageBytes: item.image.byteLength,
    payloadBytes: size(item),
    ...stats,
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
    ensure(last.ordinal === ordinal)
    ensure(last.exitCode !== null)
    return { frame, status: last.exitCode }
  }
  throw Error('Missing command boundary')
}

export function createProbe(
  kernel: Uint8Array<ArrayBuffer>,
  create: CreateTerminal,
  {
    memory = () => ({}),
    observe,
  }: {
    memory?: () => object
    observe: (stage: 'ready' | 'save' | 'restore') => Promise<object>
  },
) {
  ensure(bytesToHex(sha256(kernel)) === GUEST_BUILD, 'Unexpected guest image')
  const config = { kernel, cpus: 1, memoryMiB: 192, worker: false as const }
  async function run(
    actions: readonly Input[],
    source: WorkFile[] | Checkpoint,
    save?: ReturnType<typeof history>,
  ) {
    const start = performance.now()
    const samples: object[] = []
    const rejected: { ordinal: number; skipped: string }[] = []
    const saved = Array.isArray(source) ? undefined : source
    const files = Array.isArray(source) ? source : source.files
    const restore = saved && decodeSnapshot(saved.image)
    const fs = new WorkFiles(
      files.map(({ path, bytes }) => ({
        path,
        bytes: bytes.slice(),
      })),
    )
    ensure(!fs.exists('/expected.txt'))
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
      ensure(vm.stats().net === undefined)
      if (!restore) await vm.mount('/work', fs, { inodes: 'path' })
      const tty = restore
        ? await vm.attach(restore.ttys![0]!, { replay: false })
        : await vm.spawn('/bin/sh', ['-c', program], {
            ...grid,
            cwd: '/work',
            detachable: true,
          })
      const reader = watchOutput(tty.output.getReader())
      let output = new Uint8Array(saved?.output ?? [])
      const read = async () => {
        const { value, done } = await reader.read()
        if (done) return false
        ensure(
          output.byteLength + value.byteLength <= 65536,
          'Output exceeds replay budget',
        )
        const next = new Uint8Array(output.length + value.length)
        next.set(output)
        next.set(value, output.length)
        output = next
        terminal.feed(value)
        ensure(
          terminal.readReplies().length === 0,
          'Unexpected query in fixture',
        )
        return true
      }
      let ordinal = saved?.ordinal ?? 0
      if (saved) {
        terminal.feed(output)
        ensure(terminal.readReplies().length === 0)
        ensure(
          stateDigest(terminal.snapshot(), select()) === saved.digest,
          'Restored state differs',
        )
      } else {
        ensure(tty.sessionId)
        while (!decoder.decode(output).includes('READY'))
          ensure(await read(), 'Guest did not start')
      }
      const readyMs = elapsed(start)
      const readyMemory = memory()
      if (save) Object.assign(readyMemory, await observe('ready'))
      let firstCommandMs = 0
      let code = 0
      for (const action of actions) {
        await tty.write(action + '\n')
        const { frame, status } = await boundary(terminal, read, ++ordinal)
        code = status
        if (action !== 'check')
          ensure(code === 0, 'Unexpected failure before comparison')
        if (action === 'left' || action === 'right') {
          const value = action === 'left' ? '42' : '43'
          ensure(frame.visibleLines.some((line) => line.text === value))
        }

        if (!firstCommandMs) {
          firstCommandMs = elapsed(start)
          if (saved) Object.assign(readyMemory, await observe('restore'))
        }
        if (action === 'join' || action === 'drain' || action === 'confirm') {
          ensure(
            writerCaughtUp(
              fs.readFile('/writer.txt'),
              frame.visibleLines.map((line) => line.text),
              action !== 'join',
            ),
            'Missing or repeated background output',
          )
        }
        if (save) {
          const started = performance.now()
          const waiting = reader.peek()
          const digest = stateDigest(frame, select())
          if (action === 'writer' || action === 'notice') {
            // Hold the terminal at the completed command. Release the real
            // child only now so its bytes must trail the observed boundary.
            await tty.write('release\n')
            ensure(!(await waiting).done)
            if (action === 'writer') {
              const deadline = performance.now() + 3000
              while (
                !fs.exists('/writer.txt') ||
                fs.stat('/writer.txt')?.size !== trace.length
              ) {
                ensure(
                  performance.now() < deadline,
                  'Background writer timed out',
                )
                await new Promise((resolve) => setTimeout(resolve, 5))
              }
            }
          }
          const sample = await capture(vm, tty, select, output, frame, save, {
            started,
            digest,
            pending: reader.pending,
          })
          if (action === 'writer' || action === 'notice') {
            ensure(
              sample.skipped === (action === 'writer' ? 'files' : 'output'),
              'Accepted a mismatched checkpoint',
            )
            rejected.push({ ordinal, skipped: sample.skipped })
          } else {
            ensure(
              !sample.skipped,
              'Unexpected change between command and snapshot',
            )
            samples.push({ ...sample, ...memory(), ...(await observe('save')) })
          }
        }
      }
      // A marker alone never constitutes an execution result.
      await tty.write('finish\n')
      while (await read()) {}
      const end = await tty.ended
      ensure(
        end.type === 'exit' && end.code === code,
        'Shell exit disagrees with last boundary',
      )
      return {
        readyMs,
        readyMemory,
        rejected,
        samples,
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

  async function sequence() {
    const checkpoints = history()
    const original = await run(steps, seed, checkpoints)
    ensure(original.samples.length === 10 && original.code === 1)
    ensure(original.actual && decoder.decode(original.actual) === 'a\n\nc\n')
    ensure(original.trace === 'changed\n')
    ensure(!checkpoints.has(7))
    const fork = checkpoints.get(8)
    const restores = []
    for (const branch of ['left', 'right'] as const) {
      const fixed = branch === 'left'
      const result = await run(
        fixed ? [branch, 'repair', 'check'] : [branch, 'check'],
        fork,
      )
      ensure(result.pid === original.pid && result.code === (fixed ? 0 : 1))
      ensure(result.trace === (fixed ? '42\n' : '43\n'))
      const expected = fixed ? recipe[2]!.bytes : original.actual
      ensure(
        result.actual?.length === expected.length &&
          result.actual.every((b, i) => b === expected[i]),
      )
      restores.push({
        readyMs: result.readyMs,
        firstCommandMs: result.firstCommandMs,
        code: result.code,
        ...result.readyMemory,
      })
    }
    return {
      actual: original.actual,
      report: {
        guestMemoryMiB: config.memoryMiB,
        grid,
        bootMs: original.readyMs,
        ready: original.readyMemory,
        maxEntries,
        maxBytes,
        samples: original.samples,
        restores,
      },
    }
  }

  async function writer() {
    const checkpoints = history()
    const result = await run(
      ['location', 'writer', 'join', 'notice', 'drain'],
      seed,
      checkpoints,
    )
    ensure(result.rejected.length === 2 && result.samples.length === 3)
    ensure(checkpoints.has(1) && !checkpoints.has(2))
    ensure(checkpoints.has(3) && !checkpoints.has(4))
    const resumed = await run(['confirm'], checkpoints.get(5))
    ensure(resumed.pid === result.pid && resumed.code === 0)
    return {
      rejected: result.rejected,
      lines: writes.length + notices.length,
      samples: result.samples,
      restoredOrdinal: 5,
      resumedCode: resumed.code,
      ...resumed.readyMemory,
      firstCommandMs: resumed.firstCommandMs,
    }
  }

  return { run, sequence, writer }
}
