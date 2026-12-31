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

function fake(code = 0) {
  const calls: { args: string[]; input?: string }[] = []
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
      assert.equal(program, '/bin/sh')
      calls.push({ args, input: options?.input })
      return { exitCode: code }
    },
    async spawn() {
      return pty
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
  const call = f.calls.at(-1)!
  assert.ok(call.input?.endsWith(source + '\n'))
  assert.ok(!JSON.stringify(call.args).includes('user script'))
  const token = /\x1e([0-9a-f]{32}):1:E:/.exec(call.args.at(-1)!)![1]!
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
