import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { summarize } from './mutation-report.ts'

test('each mutation target needs real kills, including on the threshold', () => {
  const killed = { status: 'Killed' }
  const files = {
    strong: { mutants: Array(200).fill(killed) },
    edge: { mutants: [...Array(9).fill(killed), { status: 'Survived' }] },
    weak: {
      mutants: [
        ...Array(8).fill(killed),
        { status: 'Timeout' },
        { status: 'NoCoverage' },
      ],
    },
    empty: { mutants: [{ status: 'CompileError' }] },
    stalled: { mutants: [{ status: 'Timeout' }] },
  }
  const { failed, markdown } = summarize(
    files,
    [...Object.keys(files), 'missing'],
    90,
  )
  assert.deepEqual(failed, ['weak', 'empty', 'stalled', 'missing'])
  assert.match(markdown, /weak \| 90\.00% \| 80\.00% \| 8 \| 0 \| 1 \| 1 \| 0/)
  assert.match(markdown, /empty \| n\/a \| n\/a \| 0 \| 0 \| 0 \| 0 \| 1/)
})

test('feature tests join the selected mutation group and invalid registrations fail before the runner starts', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'potty-mutation-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'testbench'))
  const file = join(dir, 'testbench', 'example.mutations.json')
  const config = new URL('../stryker.config.mjs', import.meta.url)
  function load(group = 'review') {
    return spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        'import config from ' +
          JSON.stringify(config.href) +
          '; console.log(JSON.stringify(config))',
      ],
      { cwd: dir, encoding: 'utf8', env: { POTTY_MUTATION_TARGET: group } },
    )
  }
  const extra = {
    group: 'review',
    mutate: ['packages/example/src/check.ts'],
    tests: ['example.test.ts'],
  }
  writeFileSync(file, JSON.stringify(extra))
  const result = load()
  assert.equal(result.status, 0, result.stderr)
  const { mutate, ignorePatterns, commandRunner } = JSON.parse(result.stdout)
  assert.deepEqual(mutate, [
    'packages/protocol/src/screen-diff.ts',
    ...extra.mutate,
  ])
  assert.ok(ignorePatterns.includes('!testbench/example.test.ts'))
  assert.ok(ignorePatterns.includes('!packages/session/src/node/review.mjs'))
  assert.match(commandRunner.command, /test -s testbench\/example\.test\.ts &&/)
  assert.doesNotMatch(load('frames').stdout, /example\.test/)
  for (const invalid of [
    { group: 'absent' },
    { mutate: ['../unrelated.ts'] },
    { tests: [] },
    { tests: ['two names.test.ts'] },
  ]) {
    writeFileSync(file, JSON.stringify({ ...extra, ...invalid }))
    const failure = load()
    assert.equal(failure.status, 1)
    assert.match(failure.stderr, /Invalid mutation inputs/)
  }
})
