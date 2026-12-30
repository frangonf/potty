import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import protocol from '../dist/runtime/packages/protocol/wire.cjs'
import runtime from '../dist/runtime/packages/sidecar/host.cjs'
import { reserveJob } from '../dist/runtime/packages/sidecar/receipts.mjs'
import type { Job, SessionInfo } from '../packages/sidecar/src/types.ts'

const host = runtime as typeof import('../packages/sidecar/src/host.ts').default
const wire: typeof import('../packages/protocol/src/wire.ts').default = protocol
const cli = fileURLToPath(
  new URL('../dist/runtime/apps/cli/potty.mjs', import.meta.url),
)
const { version, limits, examples } = JSON.parse(
  readFileSync(
    new URL('../docs/contracts/cli-v1.json', import.meta.url),
    'utf8',
  ),
)

function project(t: TestContext, start = false) {
  const base = realpathSync(mkdtempSync('/tmp/pt-cli-'))
  const root = join(base, 'project')
  mkdirSync(root)
  const binding = host.projectBinding(root, { stateRoot: join(base, 'potty') })
  const manager = start
    ? host.connectProject(binding, {
        cleanOnly: true,
        tasks: true,
        sessionLimit: limits.running,
      })
    : undefined
  t.after(async () => {
    await manager?.close()
    rmSync(base, { recursive: true, force: true })
  })

  // The reader can never start a child. Only the test owns a manager.
  function call(success: boolean, ...args: string[]) {
    const reply = spawnSync(
      process.execPath,
      [
        '--permission',
        '--allow-fs-read=' + base,
        '--allow-fs-read=' + process.execPath,
        '--allow-fs-read=' + join(dirname(cli), '../..'),
        '--allow-fs-write=' + base,
        // Node gates the private Unix socket behind its net permission.
        ...(start ? ['--allow-net'] : []),
        cli,
        ...args,
        '--project',
        root,
        '--clean',
      ],
      {
        cwd: base,
        env: {
          HOME: base,
          TMPDIR: base,
          XDG_STATE_HOME: base,
          PATH: '/usr/bin:/bin',
        },
        encoding: 'utf8',
        timeout: 8000,
        maxBuffer: limits.responseBytes,
      },
    )
    assert.ifError(reply.error)
    assert.equal(reply.status, success ? 0 : 1, reply.stderr)
    assert.ok(
      Buffer.byteLength(reply.stdout + reply.stderr) <= limits.responseBytes,
    )
    if (success) {
      assert.match(reply.stdout, /^[^\n]+\n$/)
      return JSON.parse(reply.stdout)
    }
    assert.equal(reply.stdout, '')
    return reply.stderr
  }
  return {
    binding,
    manager,
    read: (...args: string[]) => call(true, ...args),
    reject: (...args: string[]) => call(false, ...args),
  }
}

test('published v1 bounds agree with the manager and transcript validators', () => {
  assert.equal(version, 1)
  assert.deepEqual(limits, {
    running: wire.MAX_SESSION_LIMIT,
    history: 32,
    jobs: 40,
    nameUtf16: 64,
    transcriptUtf16: wire.TRANSCRIPT_LIMIT,
    responseBytes: 524288,
  })
  const name = '💡'.repeat(limits.nameUtf16 / 2)
  wire.validateRequest({ type: 'rename', name })
  assert.throws(() =>
    wire.validateRequest({ type: 'rename', name: name + 'a' }),
  )
  const text = '💡'.repeat(limits.transcriptUtf16 / 2)
  wire.validateTranscript({ text, truncated: false })
  for (const invalid of [text + 'a', '\x1b', '\r', '\x85'])
    assert.throws(() =>
      wire.validateTranscript({ text: invalid, truncated: false }),
    )
  const { jobs, results, status } = examples
  const ids = jobs.map((row: Job | SessionInfo) => row.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const id of ids) wire.validateReceiptId(id)
  assert.deepEqual(
    results.map((row: { id: string }) => row.id),
    ids.slice(1),
  )
  assert.deepEqual(
    [
      status.running.sessionId,
      status.exited.sessionId,
      status.signaled.sessionId,
    ],
    ids.slice(0, 3),
  )
})

test('jobs, result and status do not start a missing manager or retry unknown work', (t) => {
  const { binding, read, reject } = project(t)
  const { unknown } = examples.status
  assert.deepEqual(read('jobs', '--json'), [])
  assert.match(reject('status', unknown.id), /No recorded job receipts/)
  reserveJob(binding.directory, unknown.id, unknown.sessionId)
  assert.match(
    reject('result', unknown.sessionId, '--json'),
    /No running manager/,
  )
  assert.deepEqual(read('status', unknown.id), unknown)
  assert.match(reject('result', 'check', '--json'), /Invalid session ID/)
  assert.match(reject('result', unknown.sessionId), /--json/)
  assert.match(reject('jobs', '--capture', '--json'), /--capture requires run/)
  assert.equal(
    host.connectProject(binding, { cleanOnly: true, existingOnly: true }),
    null,
  )
})

test(
  'the emitted CLI serves the shared examples even at 8 running and 32 retained jobs',
  { timeout: 60000 },
  async (t) => {
    const { manager, read, reject } = project(t, true)
    assert.ok(
      manager && manager.owned && !manager.persistent && manager.cleanOnly,
    )
    const { jobs, results, status } = examples
    const shell = await manager.open(() => {}, undefined, { mode: 'clean' })
    assert.deepEqual(read('jobs', '--json'), [])
    assert.equal(shell.send({ type: 'input', text: 'exit\n' }), true)
    await shell.closed

    const task = (argv: string[], capture?: true, receiptId?: string) =>
      manager.open(
        () => {},
        undefined,
        { mode: 'clean' },
        { name: 'check', argv, capture, receiptId },
      )
    const finish = async (
      argv: string[],
      capture?: true,
      receiptId?: string,
    ) => {
      const job = await task(argv, capture, receiptId)
      await job.closed
      return job.id
    }
    const empty = await finish(['/usr/bin/true'], true)
    const signaled = await finish(
      [process.execPath, '-e', 'process.kill(process.pid, "SIGTERM")'],
      undefined,
      status.signaled.id,
    )
    const failed = await finish(
      [
        process.execPath,
        '-e',
        'process.stdout.write("synthetic\\t💡\\n"); process.exitCode = 7',
        'private-argument',
      ],
      true,
      status.exited.id,
    )
    for (let n = 3; n < limits.history; n++) await finish(['/usr/bin/true'])
    const live = await task(['/bin/cat'], undefined, status.running.id)
    // Eight attached peers would leave no connection for a reader.
    for (let n = 1; n < limits.running; n++)
      await (await task(['/bin/cat'])).detach()

    const before = await manager.overview()
    const list: (Job | SessionInfo)[] = read('jobs', '--json')
    assert.equal(list.length, limits.jobs)
    assert.equal(new Set(list.map((row) => row.id)).size, limits.jobs)
    assert.deepEqual(list, [...before.sessions, ...before.history])
    assert.doesNotMatch(
      JSON.stringify(list),
      /synthetic|private-argument|argv|transcript/,
    )
    const ids = [live.id, failed, signaled, empty]
    // Replace only process-specific values before comparing the actual JSON.
    assert.deepEqual(
      ids.map((id, i) => {
        const row = list.find((r) => r.id === id)!
        wire.validateReceiptId(row.id)
        assert.ok(Number.isSafeInteger(row.started))
        const sample = jobs[i]
        const common = { ...row, id: sample.id, started: sample.started }
        if ('ended' in row) {
          assert.ok(Number.isSafeInteger(row.ended))
          return { ...common, ended: sample.ended }
        }
        assert.equal(row.pid, live.pid)
        return { ...common, pid: sample.pid }
      }),
      jobs,
    )
    for (const [i, id] of ids.entries()) {
      if (i === 0)
        assert.match(reject('result', id, '--json'), /No retained job/)
      else
        assert.deepEqual(read('result', id, '--json'), {
          ...results[i - 1],
          id,
        })
    }
    for (const [sample, sessionId] of [
      [status.running, live.id],
      [status.exited, failed],
      [status.signaled, signaled],
    ]) {
      assert.deepEqual(read('status', sample.id), { ...sample, sessionId })
    }
    assert.match(reject('result', randomUUID(), '--json'), /No retained job/)
    assert.match(
      reject('result', status.exited.id, '--json'),
      /No retained job/,
    )
    assert.match(reject('status', failed), /No recorded job/)
    assert.deepEqual(await manager.overview(), before)

    // Finishing a task evicts exactly the oldest retained result.
    assert.equal(live.send({ type: 'input', text: '\x04' }), true)
    await live.closed
    const remaining: (Job | SessionInfo)[] = read('jobs', '--json')
    assert.equal(remaining.length, limits.jobs - 1)
    assert.deepEqual(
      new Set(remaining.map((row) => row.id)),
      new Set(list.map((row) => row.id).filter((id) => id !== empty)),
    )
    assert.match(reject('result', empty, '--json'), /No retained job/)
    assert.deepEqual(read('result', failed, '--json'), {
      ...results[0],
      id: failed,
    })
    await manager.close()
    assert.deepEqual(read('jobs', '--json'), [])
    assert.match(reject('result', failed, '--json'), /No running manager/)
    assert.deepEqual(read('status', status.exited.id), {
      ...status.exited,
      sessionId: failed,
    })
  },
)
