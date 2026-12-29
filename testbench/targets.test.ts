import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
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
