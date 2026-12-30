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
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import runtime from '../dist/runtime/packages/sidecar/host.cjs'
import type { JournalEntry } from '../packages/sidecar/src/types.ts'

const host = runtime as typeof import('../packages/sidecar/src/host.ts').default
const cli = fileURLToPath(
  new URL('../dist/runtime/apps/cli/potty.mjs', import.meta.url),
)

test(
  'job 33 evicts only the oldest transcript and leaves its receipt intact',
  { timeout: 60000 },
  async (t) => {
    const base = realpathSync(mkdtempSync('/tmp/pt-jobs-'))
    const root = join(base, 'project')
    mkdirSync(root)
    const binding = host.projectBinding(root, {
      stateRoot: join(base, 'potty'),
    })
    const manager = host.connectProject(binding, {
      cleanOnly: true,
      tasks: true,
      journal: true,
    })
    t.after(async () => {
      await manager.close()
      rmSync(base, { recursive: true, force: true })
    })
    assert.ok(manager.owned && manager.cleanOnly && !manager.persistent)

    const call = (...args: string[]) =>
      spawnSync(process.execPath, [cli, '--clean', ...args], {
        cwd: root,
        env: {
          HOME: base,
          TMPDIR: base,
          XDG_STATE_HOME: base,
          PATH: '/usr/bin:/bin',
        },
        encoding: 'utf8',
        timeout: 8000,
      })
    const read = (...args: string[]) => {
      const reply = call(...args)
      assert.equal(reply.status, 0, reply.stderr)
      return JSON.parse(reply.stdout)
    }

    const receiptId = randomUUID()
    const ids: string[] = []
    const name = 'same check'
    const output = (n: number) => ({
      text: 'synthetic-result-' + n + '\n',
      truncated: false,
    })
    async function finish(n: number, capture?: true) {
      const code = n === 1 ? 7 : 0
      let exit: number | undefined
      const job = await manager.open(
        (event) => {
          if (event.type === 'exit') exit = event.exitCode
        },
        undefined,
        { mode: 'clean' },
        {
          name,
          capture,
          receiptId: n === 1 ? receiptId : undefined,
          argv: [
            '/bin/sh',
            '-c',
            'printf "synthetic-result-%s\\n" "$1"; exit "$2"',
            'private-argument',
            String(n),
            String(code),
          ],
        },
      )
      // The manager commits the result before sending the final exit event.
      await job.closed
      assert.equal(exit, code)
      ids.push(job.id)
      return job.id
    }
    const privateData = /private-argument|synthetic-result|argv|transcript/
    async function retained() {
      const { sessions, history } = await manager.overview()
      assert.deepEqual(sessions, [])
      assert.deepEqual(
        history.map((job) => job.id),
        ids.slice(-32).reverse(),
      )
      assert.ok(history.every((job) => job.name === name))
      assert.doesNotMatch(JSON.stringify(history), privateData)
      assert.deepEqual(read('jobs', '--json'), history)
      return history
    }

    const first = await finish(1, true)
    const second = await finish(2, true)
    for (let n = 3; n < 32; n++) await finish(n)
    const lastCaptured = await finish(32, true)
    const full = await retained()
    const selected = full.at(-1)!
    assert.equal(selected.id, first)
    assert.equal(selected.captured, true)
    assert.deepEqual(read('result', selected.id, '--json'), {
      id: first,
      transcript: output(1),
    })

    // The limit counts every completed job. A reader can still have an old
    // selection when an uncaptured job with the same label finishes.
    const newest = await finish(33)
    const current = await retained()
    assert.deepEqual(
      current.filter((job) => job.captured).map((job) => job.id),
      [lastCaptured, second],
    )
    assert.equal(await manager.transcript(selected.id), null)
    const stale = call('result', selected.id, '--json')
    assert.equal(stale.status, 1)
    assert.equal(stale.stdout, '')
    assert.match(stale.stderr, /No retained job/)
    assert.deepEqual(await manager.transcript(second), output(2))
    assert.deepEqual(await manager.transcript(lastCaptured), output(32))
    assert.deepEqual(read('result', newest, '--json'), {
      id: newest,
      transcript: null,
    })
    assert.deepEqual(read('status', receiptId), {
      id: receiptId,
      sessionId: first,
      state: 'exited',
      exitCode: 7,
    })

    const journal: JournalEntry[] = read('history', '--json')
    assert.deepEqual(
      journal.map((entry) => entry.id),
      ids.toReversed(),
    )
    for (const file of ['history.json', 'jobs.sqlite'])
      assert.equal(
        privateData.test(readFileSync(join(binding.directory, file), 'latin1')),
        false,
      )
  },
)
