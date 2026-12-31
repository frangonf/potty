import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { CommandPty as Emitted } from '../dist/runtime/packages/session/command-pty.mjs'
import { ptyProvider as runtime } from '../dist/runtime/packages/session/pty.mjs'
import { loadWasm } from '../dist/runtime/packages/sidecar/vt.mjs'
import type { Machine, GuestPty } from '../packages/session/src/types.ts'
import type { CreateTerminal } from '../packages/sidecar/src/types.ts'
import { settled } from './settled.ts'

const CommandPty =
  Emitted as unknown as typeof import('../packages/session/src/command-pty.ts').CommandPty
const ptyProvider =
  runtime as typeof import('../packages/session/src/pty.ts').ptyProvider
const createTerminal = (await loadWasm()).createTerminal as CreateTerminal

function fake(code = 0, writers = '3 \n', delivery = 0) {
  const checks: string[][] = []
  const calls: { args: string[]; input?: string }[] = []
  const tty = { holders: '19', exit: 0, wait: Promise.resolve() }
  const ended = Promise.withResolvers<Awaited<GuestPty['ended']>>()
  let output!: ReadableStreamDefaultController<Uint8Array>
  const pty: GuestPty = {
    pid: 3,
    ended: ended.promise,
    output: new ReadableStream({
      start(c) {
        output = c
      },
    }),
    async write() {},
    resize() {},
    async close() {
      ended.resolve({ type: 'exit', code: 0 })
      output.close()
    },
  }
  const vm = {
    async exec(
      program: string,
      args: string[],
      options?: { input?: string; maxBuffer?: number },
    ) {
      if (program === '/bin/fuser') {
        assert.equal(options?.maxBuffer, 4096)
        if (args.length === 1 && args[0] === '/dev/tty') {
          await tty.wait
          return { stdout: tty.holders, exitCode: tty.exit }
        }
        checks.push(args)
        assert.deepEqual(args, ['/dev/pts/9'])
        if (writers === 'fail') throw Error('unavailable')
        return {
          stdout: writers === 'missing' ? '3' : writers,
          exitCode: writers === 'missing' ? 1 : 0,
        }
      }
      assert.equal(program, '/bin/sh')
      assert.equal(args[0], '-c')
      calls.push({ args, input: options?.input })
      if (options) {
        assert.equal(options.maxBuffer, 4096)
        return { exitCode: delivery }
      }
      return { exitCode: code }
    },
    async spawn(program: string, args: string[], options: unknown) {
      assert.equal(program, '/bin/sh')
      assert.equal(args[0], '-c')
      assert.match(args[1]!, /control.*exec \/bin\/sh -i/)
      assert.deepEqual(options, {
        cwd: '/work',
        cols: 80,
        rows: 24,
        env: { TERM: 'xterm-256color', PS1: '', PS2: '' },
      })
      return { ...pty, pts: 9 }
    },
  } as unknown as Machine
  const log: string[] = []
  const commands = new CommandPty(vm, (id) => log.push('started ' + id))
  const provider = ptyProvider({
    project: 'offline test',
    createTerminal,
    spawn: (size) => commands.spawn(size),
    filterOutput: (data, write, frame) => commands.feed(data, write, frame),
  })
  return {
    commands,
    provider,
    checks,
    calls,
    tty,
    log,
    send(value: string) {
      output.enqueue(new TextEncoder().encode(value))
    },
  }
}
test('failure to prepare private guest pipes closes the terminal', async () => {
  const f = fake(1)
  await assert.rejects(
    f.provider.open({}, () => {}),
    /shell/i,
  )
  assert.equal((await f.provider.list()).sessions.length, 0)
  await f.provider.dispose()
})
test('multiline source travels only on stdin and the final VT frame precedes the report', async () => {
  const f = fake()
  const lease = await f.provider.open({}, (event) => {
    if (event.type === 'snapshot')
      f.log.push(
        event.snapshot.visibleLines
          .map((l) => l.text)
          .join('')
          .trim(),
      )
  })
  f.log.length = 0
  const source = "echo '$(:)'\ncat <<'EOF'\nuser script 🚀\nEOF"
  const pending = f.commands
    .run({ ordinal: 1, script: source, capture: true })
    .then((value) => {
      f.log.push('result')
      return value
    })
  await setImmediate()
  const call = f.calls.at(-1)!
  // The guest setup owns a private FIFO pair. Refuse to stage into files,
  // keep PS1 local and attach only the sourced script's stdin to the TTY.
  assert.match(f.calls[0]!.args[1]!, /umask 077.*mkfifo control source/)
  assert.match(call.args[1]!, /test -p control.*test -p source.*cat > source/)
  assert.equal(call.args[2], 'potty')
  const header = call.args[3]!
  assert.match(header, /^PS1='.*export -n PS1/)
  assert.match(header, /stty -icanon min 0 time 0/)
  assert.match(header, /\. \/tmp\/potty-shell\/source <\/dev\/tty$/)
  assert.ok(call.input?.endsWith(source + '\n'))
  assert.ok(!JSON.stringify(call.args).includes('user script'))
  const token = /\\036([0-9a-f]{32}):1:E:/.exec(call.args.at(-1)!)![1]!
  assert.equal(
    call.input,
    "command printf '\\036" + token + ":1:S\\037'\n(exit 0)\n" + source + '\n',
  )
  assert.equal(f.commands.active, undefined)
  await settled(
    assert.rejects(
      f.commands.run({ ordinal: 2, script: 'true', capture: false }),
    ),
  )
  f.send('\x1e' + token + ':1:S\x1f')
  await setImmediate()
  assert.equal(f.commands.active, 1)
  f.send('visible\x1e' + token + ':1:E:0::L3RtcA==\x1f')
  assert.deepEqual(await settled(pending), {
    ordinal: 1,
    exitCode: 0,
    cwd: '/tmp',
    ambiguous: false,
    transcript: { text: 'visible', truncated: false },
  })
  assert.equal(f.commands.active, undefined)
  assert.deepEqual(f.log, ['started 1', 'visible', 'result'])
  await lease.detach()
  await f.provider.dispose()
})

test('a process outside the job table retaining the PTY prevents capture', async () => {
  for (const writers of ['3 23 24 \n', '', '7\n', 'fail', 'missing', 'jobs']) {
    const f = fake(0, writers)
    await f.provider.open({}, () => {})
    const pending = f.commands.run({
      ordinal: 1,
      script: 'echo next',
      capture: true,
    })
    await setImmediate()
    const token = /\\036([0-9a-f]{32}):1:E:/.exec(
      f.calls.at(-1)!.args.at(-1)!,
    )![1]!
    f.send(
      '\x1e' +
        token +
        ':1:S\x1fprivate\r\nnext\r\n\x1e' +
        token +
        ':1:E:0:' +
        (writers === 'jobs' ? '42' : '') +
        ':L3RtcA==\x1f',
    )
    const report = await settled(pending)
    assert.equal(report.ambiguous, true)
    assert.equal(report.transcript, null)
    // Keep ambiguity even after a delayed writer disappears. The user
    // must not see its old output attributed to a different submission.
    const next = f.commands.run({ ordinal: 2, script: 'true', capture: true })
    f.send(
      '\x1e' + token + ':2:S\x1fother\x1e' + token + ':2:E:0::L3RtcA==\x1f',
    )
    assert.equal((await settled(next)).transcript, null)
    assert.equal(f.checks.length, writers === 'jobs' ? 0 : 1)
    await f.provider.dispose()
  }
})

for (const [problem, holders] of Object.entries({
  init: '3',
  'init-prefix': '3 19',
  'init-suffix': '3 19',
  alias: '59 3 19',
  'alias-failed': '3 19',
  'alias-empty': '',
  'alias-invalid': '3? 19',
  late: '19 3',
  none: '3  \n 19',
})) {
  test(
    'verify PTY and controlling terminal ownership · ' + problem,
    async (t) => {
      const f = fake()
      t.after(() => f.provider.dispose())
      // Even if only known holders remain, an incomplete baseline cannot
      // distinguish the original guest from later terminal writers.
      if (problem === 'init') f.tty.exit = 1
      if (problem === 'init-prefix') f.tty.holders = '19 ?23'
      if (problem === 'init-suffix') f.tty.holders = '19 23?'
      await f.provider.open({}, () => {})
      f.tty.exit = problem === 'alias-failed' ? 1 : 0
      f.tty.holders = holders
      const probe = Promise.withResolvers<void>()
      f.tty.wait = probe.promise
      const pending = f.commands.run({
        ordinal: 1,
        script: 'echo next',
        capture: true,
      })
      const line = f.calls.at(-1)!.args.at(-1)!
      const token = /\\036([0-9a-f]{32}):/.exec(line)![1]!
      const tag = '\x1e' + token + ':1'
      f.send(tag + ':S\x1fnext\r\n' + tag + ':E:0::L3RtcA==\x1f')
      await setImmediate()
      if (problem === 'late') {
        // Another chunk arrives after the marker, before the ownership reply.
        f.send('late\r\n')
        await setImmediate()
      }
      probe.resolve()
      const result = await settled(pending)
      assert.equal(result.ambiguous, problem !== 'none', problem)
      assert.deepEqual(
        result.transcript,
        problem === 'none' ? { text: 'next\n', truncated: false } : null,
        problem,
      )
    },
  )
}

test('a later command starts in standard rendition without revealing earlier hidden cells', async () => {
  for (const escape of [
    '\x1b[8m',
    '\x1b[?1049h\x1b[?25l\x1b[8m',
    '\x1b]0;title',
  ]) {
    const f = fake()
    let last: import('../packages/session/src/index.ts').Snapshot | undefined
    await f.provider.open({}, (e) => {
      if (e.type === 'snapshot') last = e.snapshot
    })
    for (const ordinal of [1, 2]) {
      const pending = f.commands.run({
        ordinal,
        script: 'synthetic',
        capture: ordinal === 2,
      })
      const line = f.calls.at(-1)!.args.at(-1)!
      const token = /\\036([0-9a-f]{32}):/.exec(line)![1]!
      assert.doesNotMatch(
        line,
        /[\x1e\x1f]/,
        'ash tracing must not emit a literal record',
      )
      const tag = '\x1e' + token + ':' + ordinal
      f.send(
        tag +
          ':S\x1f' +
          (ordinal === 1 ? 'AB' + escape + '!' : 'X') +
          tag +
          ':E:0::L3RtcA==\x1f',
      )
      const report = await settled(pending)
      if (ordinal === 2)
        assert.deepEqual(report.transcript, { text: 'X', truncated: false })
    }
    assert.ok(last?.cursorVisible)
    assert.equal(last.isAltScreen, false)
    const cells = last.cells.filter((c) => !c.invisible)
    assert.equal(cells.map((c) => c.text).join(''), 'ABX')
    await f.provider.dispose()
  }
})

test('unopened and undelivered shell requests fail without a second submission', async () => {
  const f = fake(0, '', 1)
  const request = { ordinal: 1, script: 'echo once', capture: false }
  await settled(assert.rejects(f.commands.run(request), /not opened/))
  assert.equal(f.calls.length, 0)
  await f.provider.open({}, () => {})
  await settled(assert.rejects(f.commands.run(request), /delivery failed/))
  assert.equal(f.calls.filter((c) => c.input).length, 1)
  await f.provider.dispose()
})
