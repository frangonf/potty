import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createBundle, parseBundle } from '../packages/protocol/src/bundle.ts'
import { createPatch, withScript } from '../packages/protocol/src/patch.ts'
import { digest } from '../packages/protocol/src/files.ts'
import { prepareWithheld as prepare } from '../dist/runtime/packages/session/withheld.mjs'

const prepareWithheld =
  prepare as typeof import('../packages/session/src/withheld.ts').prepareWithheld

const encode = (text: string) => new TextEncoder().encode(text)
const fixture = resolve('testbench/fixtures/filter')
const script = [
  'test ! -e /work/expected.txt && test ! -e /tmp/previous || exit 5',
  'test "$(ls -A /work | wc -l)" = 2 || exit 6',
  'if echo attempt > /work/changed 2>/dev/null; then exit 7; fi',
  'echo started > /tmp/previous',
  'cat "$1" >&2',
  'awk \'{print $2}\' "$1"',
  '',
].join('\n')
const cases = [
  { input: '304  FIRST_PRIVATE\n', expected: 'FIRST_PRIVATE\n' },
  { input: '404   SECOND_PRIVATE\n', expected: 'SECOND_PRIVATE\n' },
]
const files = ['filter.sh', 'input.txt', 'expected.txt'].map((path) => ({
  path,
  bytes: new Uint8Array(readFileSync(join(fixture, path))),
}))
const bundle = await createBundle('filter', files, {
  exitCode: 0,
  stdout: encode('ok\n\ncreated\n'),
})
const base = await parseBundle(bundle)
const patch = createPatch(base, script)
const suite = JSON.stringify({ base: base.id, cases })

test('a mismatch does not skip later checks or expose the oracle to the runner', async () => {
  const candidate = withScript(base, script)
  const check = prepareWithheld(base.id, candidate, JSON.parse(suite))
  candidate[0]!.bytes.fill(0)
  let count = 0
  const passed = await check(async (...args) => {
    assert.equal(args.length, 2)
    const [program, input] = args
    assert.ok(new TextDecoder().decode(program) === script)
    assert.ok(new TextDecoder().decode(input) === cases[count]!.input)
    program.fill(0)
    input.fill(0)
    const stdout =
      count === 0 ? encode('wrong') : encode(cases[count]!.expected)
    count++
    return { exitCode: 0, stdout }
  })
  assert.equal(passed, false)
  assert.equal(count, cases.length)
})

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'potty-suite-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const put = (name: string, text: string) =>
    writeFileSync(join(root, name), text, { mode: 0o600 })
  const run = (expected: number, ...args: string[]) => {
    const child = spawnSync(
      process.execPath,
      [resolve('apps/cli/src/case.ts'), ...args],
      {
        env: { HOME: root, PATH: '/usr/bin:/bin', TMPDIR: root },
        cwd: root,
        timeout: 30000,
        encoding: 'utf8',
      },
    )
    // Avoid including captured output even in a failing test diagnostic.
    assert.ok(
      ![child.stdout, child.stderr].some((text) => text?.includes('PRIVATE')),
      'Leaked held-out data',
    )
    assert.equal(child.status, expected)
    if (expected === 2) {
      assert.equal(child.stdout, '')
      assert.ok(child.stderr)
      return
    }
    assert.equal(child.stderr, '')
    return JSON.parse(child.stdout)
  }
  put('base', bundle)
  put('patch', patch)
  put('PRIVATE-suite', suite)
  const selected = ['base', 'patch', '--suite', 'PRIVATE-suite']
  const inspect = () => run(0, 'inspect', ...selected)
  const verify = (expected: number, approval: string) =>
    run(expected, 'verify', ...selected, '--approve', approval)
  return { root, put, run, selected, inspect, verify }
}

test(
  'offline CLI runs the public failure, repair and every held-out input in separate read-only guests',
  { timeout: 90000 },
  async (t) => {
    const { root, put, run, inspect, verify } = setup(t)
    const { approval: publicHash } = run(0, 'inspect', 'base', 'patch')
    assert.equal(publicHash, await digest(encode(patch)))
    const publicProof = run(
      0,
      'verify',
      'base',
      'patch',
      '--approve',
      publicHash,
    )
    assert.deepEqual(Object.keys(publicProof).sort(), [
      'base',
      'candidate',
      'exitCode',
      'outputSha256',
      'passed',
      'patchSha256',
      'version',
    ])
    const preview = inspect()
    assert.equal(preview.base, base.id)
    assert.equal(preview.proposedScript, script)
    assert.equal(preview.target, 'offline-withheld')
    assert.match(preview.approval, /^[a-f0-9]{64}$/)
    assert.equal(
      preview.approval,
      await digest(
        encode(
          JSON.stringify(['offline-withheld', 1, base.id, publicHash, suite]),
        ),
      ),
    )
    assert.notEqual(preview.approval, publicHash)
    verify(2, publicHash)
    run(2, 'verify', 'base', 'patch', '--approve', preview.approval)
    const proof = verify(0, preview.approval)
    assert.deepEqual(proof, {
      target: 'offline-withheld',
      base: base.id,
      patchSha256: publicHash,
      approval: preview.approval,
      publicPassed: true,
      passed: true,
    })
    // A candidate can succeed on public data by memorising the answer.
    const memorised = createPatch(base, "printf 'ok\\nretry\\ncreated\\n'\n")
    put('patch', memorised)
    verify(2, preview.approval)
    const rejected = verify(1, inspect().approval)
    assert.equal(rejected.publicPassed, true)
    assert.equal(rejected.passed, false)
    put('patch', patch)
    // Re-approving a changed final expectation must change the overall verdict.
    put(
      'PRIVATE-suite',
      JSON.stringify({
        base: base.id,
        cases: [cases[0], { ...cases[1], expected: 'OTHER_PRIVATE\n' }],
      }),
    )
    verify(2, preview.approval)
    const changed = inspect()
    assert.notEqual(changed.approval, preview.approval)
    assert.equal(verify(1, changed.approval).passed, false)
    assert.deepEqual(readdirSync(root).sort(), [
      'PRIVATE-suite',
      'base',
      'patch',
    ])
    assert.equal(readFileSync(join(root, 'base'), 'utf8'), bundle)
    assert.equal(readFileSync(join(root, 'patch'), 'utf8'), patch)
  },
)

test(
  'a failing public check skips private runs and a private timeout never prints guest output',
  { timeout: 45000 },
  (t) => {
    const { put, inspect, verify } = setup(t)
    const singleLine = '[ "$(wc -l < "$1")" -eq 1 ]'
    put('patch', createPatch(base, singleLine + ' && kill -TERM $$\nexit 1\n'))
    const failed = verify(1, inspect().approval)
    assert.equal(failed.publicPassed, false)
    assert.equal(failed.passed, false)
    put(
      'patch',
      createPatch(
        base,
        'if ' +
          singleLine +
          '; then cat "$1"; cat "$1" >&2; sleep 30; fi\n' +
          script,
      ),
    )
    const { approval } = inspect()
    const start = performance.now()
    verify(2, approval)
    assert.ok(
      performance.now() - start >= 4500,
      'Guest stopped before its five-second execution deadline',
    )
  },
)

test(
  'offline suite inspection rejects stale, ambiguous, invalid, oversized and linked inputs without revealing them',
  { timeout: 45000 },
  async (t) => {
    const { root, put, run, selected, inspect, verify } = setup(t)
    const { approval } = inspect()
    run(2, 'verify', ...selected)
    run(2, 'verify', ...selected, '--approve', approval, '--extra')
    run(2, 'inspect', 'base', 'patch', '--suite', 'PRIVATE-absent')
    symlinkSync(join(root, 'PRIVATE-suite'), join(root, 'PRIVATE-link'))
    run(2, 'inspect', 'base', 'patch', '--suite', 'PRIVATE-link')
    for (const invalid of [
      '{"PRIVATE":oops}',
      suite.replace('"base"', '"base":"PRIVATE","base"'),
      suite.replace(base.id, '0'.repeat(64)),
      JSON.stringify({ base: base.id, cases, extra: 'PRIVATE' }),
      ...[
        [],
        [cases[0], cases[0]],
        [...cases, ...cases, ...cases],
        [{ input: '200 ok\n500  retry\n201 created\n', expected: 'PRIVATE' }],
        [{ ...cases[0], expected: 'PRIVATE\r\n' }],
        [{ ...cases[0], input: 'PRIVATE' + 'a'.repeat(65536) }],
        [{ ...cases[0], extra: 'PRIVATE' }],
      ].map((cases) => JSON.stringify({ base: base.id, cases })),
      'PRIVATE' + 'x'.repeat(1024 * 1024),
    ]) {
      put('PRIVATE-suite', invalid)
      run(2, 'inspect', ...selected)
    }
    put('PRIVATE-suite', suite)
    put('base', bundle.replace('filter.sh', 'expected.txt'))
    verify(2, approval)
    // Even a consistent set of newly bound inputs cannot bypass replay.
    const drift = await createBundle('filter', files, {
      exitCode: 0,
      stdout: encode('drift'),
    })
    const changed = await parseBundle(drift)
    put('base', drift)
    put('patch', createPatch(changed, script))
    put('PRIVATE-suite', JSON.stringify({ base: changed.id, cases }))
    verify(2, approval)
    const next = inspect()
    assert.notEqual(next.approval, approval)
    verify(2, next.approval)
  },
)
