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

function fake(code = 0, writers = '3 \n') {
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
    async exec(program: string, args: string[], options?: { input?: string }) {
      if (program === '/bin/fuser') {
        if (args.length === 1 && args[0] === '/dev/tty') {
          await tty.wait
          return { stdout: tty.holders, exitCode: tty.exit }
        }
        assert.deepEqual(args, ['/dev/pts/9'])
        if (writers === 'fail') throw Error('unavailable')
        return { stdout: writers, exitCode: writers === 'missing' ? 1 : 0 }
      }
      assert.equal(program, '/bin/sh')
      calls.push({ args, input: options?.input })
      return { exitCode: code }
    },
    async spawn() {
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
  assert.ok(call.input?.endsWith(source + '\n'))
  assert.ok(!JSON.stringify(call.args).includes('user script'))
  const token = /\\036([0-9a-f]{32}):1:E:/.exec(call.args.at(-1)!)![1]!
  assert.equal(f.commands.active, undefined)
  await assert.rejects(
    f.commands.run({ ordinal: 2, script: 'true', capture: false }),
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
    await f.provider.dispose()
  }
})

for (const [problem, holders] of Object.entries({
  init: '3 19',
  alias: '59 3 19',
  'alias-failed': '3 19',
  'alias-empty': '',
  'alias-invalid': '3? 19',
  late: '19 3',
  none: '3 19',
})) {
  test(
    'verify PTY and controlling terminal ownership · ' + problem,
    async (t) => {
      const f = fake()
      t.after(() => f.provider.dispose())
      if (problem === 'init') f.tty.exit = 1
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
