import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { createBundle } from '../dist/runtime/packages/protocol/bundle.mjs'
import {
  studyTemplate,
  summarizeStudy,
  checkFixture,
} from './reproduction-study.ts'

const revision = '2'.repeat(40)
function trial() {
  const study = studyTemplate(revision)
  return {
    ...study,
    recipientRevision: revision,
    first: 'manual',
    hiddenState: false,
    malformedLaunch: false,
    unselectedRead: false,
    extraAccess: false,
    runs: study.runs.map((run) => ({
      ...run,
      outcome: run.fixture === 'failure' ? 1 : 0,
      elapsedMs: run.method === 'manual' ? 3700 : 2800,
      steps: run.method === 'manual' ? 6 : 4,
      questions: run.method === 'manual' ? 1 : 0,
    })),
  }
}

test('the handoff exports only the two exact comparison fixtures', async () => {
  async function bundle(expected: string, actual: string, exitCode: number) {
    return Buffer.from(
      await createBundle(
        'cmp',
        [
          { path: 'expected.txt', bytes: Buffer.from(expected) },
          { path: 'actual.txt', bytes: Buffer.from(actual) },
        ],
        { exitCode, stdout: new Uint8Array() },
      ),
    )
  }
  await checkFixture('failure', await bundle('good', 'bad', 1))
  await checkFixture('control', await bundle('same\n', 'same\n', 0))
  await assert.rejects(
    checkFixture('failure', await bundle('good', 'private', 1)),
  )
  await assert.rejects(
    checkFixture('control', await bundle('same\n', 'same\n', 1)),
  )
})

test('the handoff template makes no claim about human results and compares both outcomes', () => {
  const blank = studyTemplate(revision)
  assert.match(summarizeStudy(blank), /Incomplete/)
  assert.doesNotMatch(JSON.stringify(blank), /good|bad|same|\.txt|filter\.sh/)
  const report = summarizeStudy(trial())
  assert.match(report, /failure.*900 ms.*2 steps.*1 question/)
  assert.match(report, /control.*900 ms/)
  assert.match(report, /Review with the recipient/)
  assert.doesNotMatch(report, /good|bad|same|\.txt|filter\.sh/)
})

test('unsafe, unknown, inconsistent and unhelpful observations never suggest a real test', () => {
  for (const flag of [
    'hiddenState',
    'malformedLaunch',
    'unselectedRead',
    'extraAccess',
  ]) {
    assert.match(
      summarizeStudy({ ...studyTemplate(revision), [flag]: true }),
      /Stop/,
    )
  }
  assert.match(
    summarizeStudy({ ...trial(), recipientRevision: '7'.repeat(40) }),
    /Incomplete/,
  )
  const failed = trial()
  failed.runs[0]!.outcome = 0
  assert.match(summarizeStudy(failed), /Stop/)
  const noBenefit = trial()
  for (const run of noBenefit.runs) {
    run.steps = 4
    run.elapsedMs = 2500
  }
  assert.match(summarizeStudy(noBenefit), /Stop/)
  const unknown = trial()
  assert.match(
    summarizeStudy({
      ...unknown,
      runs: unknown.runs.map((run) => ({ ...run, outcome: 'unknown' })),
    }),
    /Incomplete/,
  )
})

test('bad observations and unexpected free text are rejected without echoing the data', () => {
  const data = trial()
  for (const candidate of [
    { ...data, recipientRevision: 'PRIVATE' },
    { ...data, first: 'PRIVATE' },
    { ...data, notes: 'PRIVATE' },
    { ...data, runs: data.runs.slice(0, 3) },
    { ...data, runs: [...data.runs.slice(0, 3), data.runs[0]] },
    ...[
      { elapsedMs: -1 },
      { steps: 0.5 },
      { notes: 'PRIVATE' },
      { questions: 'PRIVATE' },
      { outcome: 'PRIVATE' },
      { inputBytes: [1, 2] },
    ].map((change) => ({
      ...data,
      runs: data.runs.map((run) => ({ ...run, ...change })),
    })),
  ])
    assert.throws(() => summarizeStudy(candidate), /^Error: Invalid study/)
})

function report(input: string) {
  return spawnSync(process.execPath, ['testbench/reproduction-study.ts'], {
    input,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin' },
  })
}

test('the local reporter accepts the generated form and hand-edited JSON whitespace', () => {
  const blank = JSON.stringify(studyTemplate(revision), null, 2) + '\n'
  assert.match(report(blank).stdout, /Incomplete/)
  const completed = JSON.stringify(trial(), null, '\t')
    .replaceAll('\n', '\r\n')
    .replace('"extraAccess": false', '"extraAccess" \r\n :\tfalse')
  for (const input of [JSON.stringify(trial()), '\r\n' + completed + '\r\n']) {
    const run = report(input)
    assert.equal(run.status, 0)
    assert.equal(run.stderr, '')
    assert.equal(run.stdout, summarizeStudy(trial()) + '\n')
  }
})

test('the local reporter refuses malformed, oversized or duplicate fields without printing fragments', () => {
  const valid = JSON.stringify(trial())
  for (const input of [
    'PRIVATE',
    JSON.stringify({ notes: 'PRIVATE' }),
    ' '.repeat(8193) + valid,
    valid.replace('"extraAccess":', '"extraAccess":true,"extraAccess":'),
    valid.replace('"outcome":', '"outcome":0,\r\n"outcome":'),
    valid.replace('"steps":', '"st\\u0065ps":"PRIVATE","steps":'),
  ]) {
    const run = report(input)
    assert.equal(run.status, 1)
    assert.equal(run.stdout, '')
    assert.match(run.stderr, /Invalid study/)
    assert.doesNotMatch(run.stderr, /PRIVATE/)
  }
})
