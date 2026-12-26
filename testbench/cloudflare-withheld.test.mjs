import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createKernel, MemoryFs } from 'unkernel/web'
import { recipeArgv } from '../packages/protocol/src/files.ts'
import { createBundle, parseBundle } from '../packages/protocol/src/bundle.ts'
import { createPatch } from '../packages/protocol/src/patch.ts'
import { prepare } from '../services/verifier/client.mjs'
import { handle, approval } from '../services/verifier/src/api.ts'

const bytes = (value) => new TextEncoder().encode(value)
const decode = (value) => new TextDecoder().decode(value)
const fail = 'cut -d " " -f2 "$1"\n'
const hardcoded = "printf 'retry\\n'\n"
const fix = 'awk \'{print $2}\' "$1"\n'
const input = '500  retry\n'
const files = [fail, input, 'retry\n'].map((value, i) => ({
  path: ['filter.sh', 'input.txt', 'expected.txt'][i],
  bytes: bytes(value),
}))
const outcome = (text) => ({ exitCode: 0, stdout: bytes(text) })
const bundle = await createBundle('filter', files, outcome('\n'))
const base = await parseBundle(bundle)
const envelope = (script) =>
  JSON.stringify({ bundle, patch: createPatch(base, script) })
const other = { input: '404   missing\n', expected: 'missing\n' }
const suite = { base: base.id, cases: [other] }
const token = 'only-for-synthetic-fixture-tests'
const url = 'https://private.example.invalid/verify'

async function verify(body, run, withheld = suite) {
  const request = new Request(url, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + token,
      'x-potty-approval': await approval(url, body),
    },
    body,
  })
  return handle(
    request,
    { POTTY_TOKEN: token, POTTY_CASES: JSON.stringify(withheld) },
    run,
  )
}

test('invalid patch or withheld configuration refuses execution before baseline', async () => {
  let runs = 0
  const run = async () => {
    runs++
    return outcome('\n')
  }
  const good = envelope(fix)
  for (const body of [
    good + ' ',
    good.replace('filter.sh', 'output.sh'),
    good.replaceAll(base.id, '0'.repeat(64)),
    bundle,
  ]) {
    assert.equal((await verify(body, run)).status, 400)
  }
  for (const invalid of [
    null,
    { ...suite, base: 'x' },
    ...[
      [],
      [{ input, expected: 'x' }],
      [other, other],
      [{ input: '\r', expected: '' }],
      [{ input: 'ok', expected: 1 }],
      [0, 1, 2, 3, 4].map((i) => ({ ...other, input: String(i) })),
    ].map((cases) => ({ ...suite, cases })),
  ]) {
    assert.equal((await verify(good, run, invalid)).status, 400)
  }
  assert.equal(runs, 0)
})

test('drift skips the candidate and a failed public case skips withheld execution', async () => {
  for (const drift of [false, true]) {
    let count = 0
    const response = await verify(envelope(fix), async () => {
      count++
      return outcome(drift ? 'other\n' : '\n')
    })
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.equal(result.matches, !drift)
    assert.equal(result.passed, false)
    assert.equal(count, drift ? 1 : 2)
  }
})

test('a hardcoded answer passes the example and fails a withheld input', async () => {
  // Exercise real shell behavior in fresh offline guests. Only the script and
  // input cross this boundary, just as they would with the Worker provider.
  const kernel = readFileSync(
    new URL(import.meta.resolve('unkernel/unkernel.wasm')),
  )
  for (const candidate of [hardcoded, fix]) {
    const body = envelope(candidate)
    const preview = await prepare(url, body)
    assert.equal(preview.proposal, candidate)
    const calls = []
    const response = await verify(body, async (...args) => {
      assert.equal(args.length, 2)
      const [script, source] = args.map(decode)
      calls.push([script, source])
      const vm = await createKernel({
        kernel,
        cpus: 1,
        memoryMiB: 192,
        worker: false,
      })
      try {
        await vm.mount(
          '/work',
          new MemoryFs({ 'filter.sh': args[0], 'input.txt': args[1] }),
          { inodes: 'path' },
        )
        const [cmd, ...argv] = recipeArgv('filter')
        const { exitCode, stdout } = await vm.exec(cmd, argv, { cwd: '/work' })
        return {
          exitCode,
          stdout: typeof stdout === 'string' ? bytes(stdout) : stdout,
        }
      } finally {
        await vm.stop()
      }
    })
    assert.deepEqual(calls, [
      [fail, input],
      [candidate, input],
      [candidate, other.input],
    ])
    assert.equal(response.status, 200)
    const text = await response.text()
    assert.doesNotMatch(text, /missing|404|retry|awk|synthetic-fixture/)
    const result = JSON.parse(text)
    assert.equal(result.patchSha256, preview.patchSha256)
    assert.equal(result.passed, candidate === fix)
    assert.equal(result.publicPassed, true)
  }
})
