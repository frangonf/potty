import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { destination, targetFixture } from './target-fixture.ts'
import {
  createBundle,
  parseBundle,
} from '../dist/runtime/packages/protocol/bundle.mjs'
import { digest } from '../dist/runtime/packages/protocol/files.mjs'

const input = Buffer.from('zebra\nantelope\nantelope\n')
const sorted = Buffer.from('antelope\nantelope\nzebra\n')

async function fixture(t: TestContext) {
  const cwd = mkdtempSync('/tmp/pt-target-')
  t.after(() => rmSync(cwd, { force: true, recursive: true }))
  const bundle = await createBundle(
    'sort',
    [{ path: 'input.txt', bytes: input }],
    { exitCode: 0, stdout: sorted },
  )
  return targetFixture(cwd, bundle)
}

test('target inspection and approval bind the input and destination before launch', async (t) => {
  const { ok, run, state, file, bundle } = await fixture(t)
  const review = ok(['inspect', file, '--local'])
  assert.match(review.approval, /^[0-9a-f]{64}$/)
  assert.equal(review.bundleId, (await parseBundle(bundle)).id)
  assert.equal(review.target, 'local')
  assert.equal(review.inputSha256, await digest(input))
  assert.equal(review.bytes, input.byteLength)
  assert.equal(review.input, input.toString())
  assert.match(review.toolSha256, /^[a-f0-9]{64}$/)
  assert.equal(existsSync(state), false)
  for (const args of [
    ['run', file],
    ['run', file, '--local'],
    ['run', file, '--local', '--approve', '0'.repeat(64)],
    [
      'run',
      file,
      '--local',
      '--approve',
      review.approval,
      '--id',
      '../outside',
    ],
    ['inspect', file, '--ssh='],
    ['inspect', file, '--ssh=-oProxyCommand=foo'],
    ['inspect', file, '--local', '--ssh=test.invalid'],
  ])
    assert.equal(run(args).status, 1)
  const missing = run(
    ['run', file, '--local', '--approve', review.approval],
    '',
    { NO_SORT: 'yes' },
  )
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /lacks executable/)
  const other = await createBundle(
    'sort',
    [{ path: 'input.txt', bytes: sorted }],
    { exitCode: 0, stdout: sorted },
  )
  writeFileSync(file, other)
  assert.equal(
    run(['run', file, '--local', '--approve', review.approval]).status,
    1,
  )
  const link = file + '.link'
  symlinkSync(file, link)
  assert.equal(run(['inspect', link, '--local']).status, 1)
  writeFileSync(file, ' '.repeat(128 * 1024 + 1))
  assert.equal(run(['inspect', file, '--local']).status, 1)
  assert.equal(existsSync(state), false)
})

test('fixed local sort compares the browser result and keeps only bounded metadata', async (t) => {
  const { ok, run, state, file } = await fixture(t)
  const review = ok(['inspect', file, '--local'])
  const args = [
    'run',
    file,
    '--local',
    '--approve',
    review.approval,
    '--id',
    randomUUID(),
  ]
  const result = ok(args)
  assert.equal(result.id, args.at(-1))
  assert.equal(result.bundleId, review.bundleId)
  assert.equal(result.exitCode, 0)
  assert.equal(result.outputSha256, await digest(sorted))
  assert.equal(result.matches, true)
  assert.deepEqual(ok(['status', result.id, '--local']), result)
  assert.match(run(args).stderr, /duplicate/i)
  assert.equal(statSync(state).mode & 0o777, 0o600)
  const contents = readFileSync(state)
  assert.equal(contents.includes('antelope'), false)
  assert.equal(contents.includes(input.toString('base64')), false)
})

test('looking up a missing attempt never creates local or peer history', async (t) => {
  const { run, state, peerState, starts } = await fixture(t)
  const id = randomUUID()
  assert.equal(run(['status', id, '--local']).status, 1)
  assert.equal(run(['status', id, '--ssh', destination]).status, 1)
  assert.equal(existsSync(dirname(state)), false)
  assert.equal(existsSync(dirname(peerState)), false)
  mkdirSync(dirname(state), { recursive: true, mode: 0o700 })
  assert.equal(run(['status', id, '--local']).status, 1)
  assert.equal(existsSync(state), false)
  assert.deepEqual(starts(), [])
})

test('an unfinished reservation in an older ledger remains readable and blocks retry', async (t) => {
  const { ok, run, state, file, starts } = await fixture(t)
  const id = randomUUID()
  const { approval, bundleId, toolSha256 } = ok(['inspect', file, '--local'])
  mkdirSync(dirname(state), { recursive: true, mode: 0o700 })
  writeFileSync(state, '', { flag: 'wx', mode: 0o600 })
  const db = new DatabaseSync(state)
  try {
    db.exec(
      'CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, result TEXT NOT NULL)',
    )
    const receipt = { version: 1, id, bundleId, toolSha256, state: 'unknown' }
    db.prepare('INSERT INTO runs VALUES (?,?)').run(id, JSON.stringify(receipt))
    db.exec('BEGIN IMMEDIATE')
    const lookup = run(['status', id, '--local'])
    assert.equal(lookup.status, 1)
    assert.deepEqual(JSON.parse(lookup.stdout), {
      target: 'local',
      id,
      bundleId,
      toolSha256,
      state: 'unknown',
    })
  } finally {
    db.close()
  }
  const retry = run(['run', file, '--local', '--approve', approval, '--id', id])
  assert.match(retry.stderr, /duplicate/i)
  assert.deepEqual(starts(), [])
})

for (const damage of ['truncated', 'missing table', 'missing primary key']) {
  test(
    'damaged target history blocks a second launch · ' + damage,
    async (t) => {
      const { ok, run, state, file, starts } = await fixture(t)
      const id = randomUUID()
      const { approval } = ok(['inspect', file, '--local'])
      const args = ['run', file, '--local', '--approve', approval, '--id', id]
      ok(args)
      if (damage === 'truncated') writeFileSync(state, '')
      else {
        const db = new DatabaseSync(state)
        try {
          db.exec('ALTER TABLE runs RENAME TO old_runs')
          if (damage === 'missing primary key') {
            db.exec('CREATE TABLE runs AS SELECT * FROM old_runs')
            db.exec('DROP TABLE old_runs')
          }
        } finally {
          db.close()
        }
      }
      const damaged = readFileSync(state)
      const lookup = run(['status', id, '--local'])
      const retry = run(args)
      assert.deepEqual(starts(), ['local'])
      assert.equal(lookup.status, 1)
      assert.equal(retry.status, 1)
      assert.ok(readFileSync(state).equals(damaged))
    },
  )
}

test('a shared or redirected ledger cannot be read or changed by a fresh run', async (t) => {
  const { ok, run, state, file, starts } = await fixture(t)
  const { approval } = ok(['inspect', file, '--local'])
  const attempt = ['run', file, '--local', '--approve', approval, '--id']
  const first = randomUUID()
  ok([...attempt, first])
  const original = readFileSync(state)
  const refused = () => {
    assert.equal(run(['status', first, '--local']).status, 1)
    assert.equal(run([...attempt, randomUUID()]).status, 1)
    assert.deepEqual(starts(), ['local'])
    assert.ok(readFileSync(state).equals(original))
  }
  chmodSync(state, 0o644)
  refused()
  chmodSync(state, 0o600)
  const backup = state + '.saved'
  linkSync(state, backup)
  refused()
  unlinkSync(state)
  symlinkSync(backup, state)
  refused()
})

test('the 4096th attempt fits, then history stays readable without eviction', async (t) => {
  const { ok, run, state, file, starts } = await fixture(t)
  const { approval } = ok(['inspect', file, '--local'])
  const attempt = ['run', file, '--local', '--approve', approval, '--id']
  const first = randomUUID()
  ok([...attempt, first])
  const before = ok(['status', first, '--local'])
  const db = new DatabaseSync(state)
  try {
    db.exec('BEGIN')
    const insert = db.prepare('INSERT INTO runs(id,result) VALUES (?,?)')
    for (let i = 1; i < 4095; i++) {
      const id = randomUUID()
      insert.run(
        id,
        JSON.stringify({
          version: 1,
          id,
          state: 'unknown',
          bundleId: before.bundleId,
          toolSha256: before.toolSha256,
        }),
      )
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
  const last = randomUUID()
  ok([...attempt, last])
  const overflow = run([...attempt, randomUUID()])
  assert.equal(overflow.status, 1)
  assert.match(overflow.stderr, /history full/i)
  assert.deepEqual(starts(), ['local', 'local'])
  assert.deepEqual(ok(['status', first, '--local']), before)
  assert.equal(ok(['status', last, '--local']).id, last)
})

for (const same of [true, false]) {
  test(
    'concurrent first submissions retain one result per ID · ' +
      (same ? 'duplicate ID' : 'distinct IDs'),
    async (t) => {
      const { ok, submit, starts, file } = await fixture(t)
      const { approval } = ok(['inspect', file, '--local'])
      const first = randomUUID()
      const ids = [first, same ? first : randomUUID()]
      const attempts = await Promise.allSettled(
        ids.map((id) =>
          submit(['run', file, '--local', '--approve', approval, '--id', id]),
        ),
      )
      const completed = attempts.filter(
        (attempt) => attempt.status === 'fulfilled',
      )
      assert.equal(completed.length, same ? 1 : 2)
      assert.deepEqual(starts(), same ? ['local'] : ['local', 'local'])
      for (const [index, attempt] of attempts.entries()) {
        if (attempt.status === 'rejected') {
          assert.match(attempt.reason.stderr, /duplicate/i)
          continue
        }
        const winner = JSON.parse(attempt.value.stdout)
        assert.equal(winner.id, ids[index])
        assert.equal(winner.matches, true)
        assert.deepEqual(ok(['status', winner.id, '--local']), winner)
      }
    },
  )
}

test('a peer rejects unsupported recipes and mismatched input or tool digests before dispatch', async (t) => {
  const { ok, run, state, bundle } = await fixture(t)
  const { id: bundleId } = await parseBundle(bundle)
  const id = randomUUID()
  const peer = ['peer']
  const { toolSha256 } = ok(
    peer,
    JSON.stringify({ version: 1, action: 'probe' }),
  )
  const request = {
    version: 1,
    action: 'run',
    id,
    bundleId,
    bundle,
    toolSha256,
  }
  const cmp = await createBundle(
    'cmp',
    [
      { path: 'expected.txt', bytes: sorted },
      { path: 'actual.txt', bytes: input },
    ],
    { exitCode: 1, stdout: new Uint8Array() },
  )
  for (const value of [
    { ...request, bundle: '{}' },
    { ...request, toolSha256: '0'.repeat(64) },
    { ...request, bundleId: '0'.repeat(64) },
    { ...request, bundle: cmp, bundleId: (await parseBundle(cmp)).id },
    { ...request, command: '/bin/sh' },
    { ...request, version: 2 },
  ])
    assert.equal(run(peer, JSON.stringify(value)).status, 1)
  assert.equal(existsSync(state), false)
})

test('SSH approval is target specific and a lost reply permits lookup without fallback', async (t) => {
  const { ok, run, state, peerState, file } = await fixture(t)
  const ssh = ['--ssh', 'guest@example.invalid']
  const remote = ok(['inspect', file, ...ssh])
  const local = ok(['inspect', file, '--local'])
  const missing = run(['inspect', file, ...ssh], '', { NO_SORT: 'yes' })
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /lacks executable/)
  assert.notEqual(remote.approval, local.approval)
  assert.equal(remote.target, 'ssh:guest@example.invalid')
  assert.equal(remote.bundleId, local.bundleId)
  const id = randomUUID()
  const args = ['run', file, ...ssh, '--id', id, '--approve']
  const incompatible = run([...args, remote.approval], '', { WRONG_BUILD: '1' })
  assert.match(incompatible.stderr, /incompatible/i)
  assert.equal(existsSync(peerState), false)
  assert.match(run([...args, local.approval]).stderr, /approval/i)
  const lost = run([...args, remote.approval], '', { LOSE_REPLY: 'yes' })
  assert.equal(lost.status, 1)
  assert.ok(lost.stderr.includes(id))
  assert.equal(existsSync(state), false)
  const status = ok(['status', id, ...ssh])
  assert.equal(status.matches, true)
  assert.equal(status.id, id)
  assert.equal(status.outputSha256, local.expectedOutputSha256)
  assert.equal(run([...args, remote.approval]).status, 1)
  assert.deepEqual(ok(['status', id, ...ssh]), status)
  assert.equal(existsSync(state), false)
})

test('a different output digest is a visible failed comparison', async (t) => {
  const { ok, run, file } = await fixture(t)
  const mismatched = await createBundle(
    'sort',
    [{ path: 'input.txt', bytes: input }],
    { exitCode: 0, stdout: input },
  )
  writeFileSync(file, mismatched)
  const { approval } = ok(['inspect', file, '--local'])
  const result = run(['run', file, '--local', '--approve', approval])
  assert.equal(result.status, 1)
  assert.equal(JSON.parse(result.stdout).matches, false)
  assert.equal(JSON.parse(result.stdout).outputSha256, await digest(sorted))
})

test('compare reads two finished CLI receipts offline and recomputes both outcomes', async (t) => {
  const { ok, run, file, starts, save } = await fixture(t)
  const local = ['--local'],
    ssh = ['--ssh', destination]
  const execute = (flags: string[]) =>
    ok([
      'run',
      file,
      ...flags,
      '--approve',
      ok(['inspect', file, ...flags]).approval,
    ])
  const a = execute(local),
    b = execute(ssh)
  assert.deepEqual(starts(), ['local', 'peer'])
  const l = save('local', a),
    r = save('remote', b)
  const args = ['compare', file, l, r, '--expect-ssh', destination]
  const check = (flags = args) => run(flags, '', { NO_LAUNCH: 'true' })
  const result = check()
  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(
    result.stdout,
    /guest@|example\.invalid|antelope|zebra|pt-target-/,
  )
  const summary = JSON.parse(result.stdout)
  assert.equal(summary.bundleId, a.bundleId)
  assert.equal(summary.inputSha256, await digest(input))
  assert.equal(summary.matches, true)
  assert.equal(summary.local.id, a.id)
  assert.equal(summary.peer.id, b.id)
  for (const entry of [summary.browser, summary.local, summary.peer]) {
    assert.equal(entry.exitCode, 0)
    assert.equal(entry.outputSha256, await digest(sorted))
  }
  for (const flags of [
    args.slice(0, 4),
    [...args, '--local'],
    [...args, '--approve', a.bundleId],
    [...args, '--expect-ssh', destination],
    [...args.slice(0, -1), 'other.invalid'],
    ['compare', file, r, l, '--expect-ssh', destination],
    ['status', b.id, ...ssh, '--expect-ssh', destination],
  ])
    assert.equal(check(flags).status, 1)
  for (const patch of [
    { target: 'local' },
    { target: 'ssh:other.invalid' },
    { bundleId: 'a'.repeat(64) },
    { id: a.id },
    { id: 'invalid' },
    { state: 'failed' },
    { state: 'unknown' },
    { toolSha256: 'fake' },
    { exitCode: 1 },
    { matches: false },
    { outputSha256: 'b'.repeat(64) },
    { private: 'must stay hidden' },
  ]) {
    save('remote', { ...b, ...patch })
    const failed = check()
    assert.equal(failed.status, 1)
    assert.equal(failed.stdout, '')
    assert.doesNotMatch(failed.stderr, /must stay hidden/)
  }
  save('remote', { ...b, exitCode: 1, matches: false })
  const mismatch = check()
  assert.equal(mismatch.status, 1)
  assert.equal(JSON.parse(mismatch.stdout).matches, false)
  // Insert an earlier duplicate that JSON.parse alone would silently ignore.
  const duplicate = '{"matches":false,' + JSON.stringify(b).slice(1)
  assert.deepEqual(JSON.parse(duplicate), b)
  writeFileSync(r, duplicate)
  assert.equal(check().status, 1)
  writeFileSync(r, ' '.repeat(4097))
  assert.equal(check().status, 1)
  save('remote', b)
  const link = r + '.link'
  symlinkSync(l, link)
  assert.equal(
    check(['compare', file, link, r, '--expect-ssh', destination]).status,
    1,
  )
  assert.deepEqual(starts(), ['local', 'peer'])
})
