import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { parseBundle } from '../packages/protocol/src/bundle.ts'

const inputs = { failure: ['good', 'bad'], control: ['same\n', 'same\n'] }
type Fixture = keyof typeof inputs
type Method = 'manual' | 'bundle'
const flags = [
  'hiddenState',
  'malformedLaunch',
  'unselectedRead',
  'extraAccess',
] as const
const sizes = (fixture: Fixture) => inputs[fixture].map((value) => value.length)
const exit = (fixture: Fixture) => (fixture === 'failure' ? 1 : 0)
type Study = Record<(typeof flags)[number], boolean | null> & {
  revision: string
  recipientRevision: string | null
  first: Method | null
  runs: {
    method: Method
    fixture: Fixture
    inputBytes: number[]
    outcome: number | 'unknown' | null
    elapsedMs: number | null
    steps: number | null
    questions: number | null
  }[]
}

export async function checkFixture(fixture: Fixture, bytes: Buffer) {
  const bundle = await parseBundle(bytes.toString())
  if (
    bundle.recipe !== 'cmp' ||
    bundle.exitCode !== exit(fixture) ||
    !bundle.files.every(
      (file, i) =>
        file.path === ['expected.txt', 'actual.txt'][i] &&
        new TextDecoder().decode(file.bytes) === inputs[fixture][i],
    )
  )
    throw Error('Refusing to export an unexpected comparison fixture.')
}

export function studyTemplate(revision: string): Study {
  return {
    revision,
    recipientRevision: null,
    first: null,
    hiddenState: null,
    malformedLaunch: null,
    unselectedRead: null,
    extraAccess: null,
    runs: (['manual', 'bundle'] as const).flatMap((method) =>
      (['failure', 'control'] as const).map((fixture) => ({
        method,
        fixture,
        inputBytes: sizes(fixture),
        outcome: null,
        elapsedMs: null,
        steps: null,
        questions: null,
      })),
    ),
  }
}

export type ComparisonRun = {
  fixture: Fixture
  elapsedMs: number
  outcome: number
}

// These are the two downloads from the real browser run. Only export
// the allowlisted synthetic cases. Keep automated and recipient times apart.
export async function writeStudy(
  failure: Buffer,
  control: Buffer,
  checks: ComparisonRun[],
) {
  await checkFixture('failure', failure)
  await checkFixture('control', control)
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: new URL('../', import.meta.url),
    encoding: 'utf8',
  }).trim()
  const out = new URL('../dist/comparison-handoff/', import.meta.url)
  await mkdir(out, { mode: 0o700 })
  const save = (name: string, bytes: string | Buffer) =>
    writeFile(new URL(name, out), bytes, { flag: 'wx', mode: 0o600 })
  await save('failure.json', failure)
  await save('control.json', control)
  for (const name of ['manual.md', 'bundle.md'])
    await save(
      name,
      await readFile(
        new URL('./fixtures/reproduction/' + name, import.meta.url),
      ),
    )
  await save(
    'observations.json',
    JSON.stringify(studyTemplate(revision), null, 2) + '\n',
  )
  const runs = checks.map(({ fixture, outcome, elapsedMs }) => ({
    fixture,
    inputBytes: sizes(fixture),
    outcome,
    elapsedMs,
  }))
  await save(
    'automated.json',
    JSON.stringify({ revision, runs }, null, 2) + '\n',
  )
  console.log(
    'Prepared synthetic cmp handoff in dist/comparison-handoff/. Recipient observations are blank.',
  )
}

function requireField(condition: unknown): asserts condition {
  if (!condition)
    throw Error('Invalid study data. Use the generated observation form.')
}

function parseObservations(text: string) {
  const study: unknown = JSON.parse(text)
  // In valid JSON each colon outside a string introduces one field.
  // A repeated key anywhere loses at least one field when parsed, even
  // when its second spelling uses escapes. Leave whitespace up to the editor.
  const fields = (json: string) =>
    json.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length - 1
  requireField(fields(text) === fields(JSON.stringify(study)))
  return study
}

function sameFields(value: object, required: object) {
  requireField(
    value &&
      typeof value === 'object' &&
      Object.keys(value).length === Object.keys(required).length &&
      Object.keys(required).every((key) => Object.hasOwn(value, key)),
  )
}

function validate(input: unknown) {
  const study = input as Study
  const template = studyTemplate('')
  sameFields(study, template)
  const revision = (value: unknown) =>
    typeof value === 'string' && /^[a-f0-9]{40}$/.test(value)
  requireField(
    revision(study.revision) &&
      (study.recipientRevision === null || revision(study.recipientRevision)),
  )
  requireField(
    study.first === null ||
      study.first === 'manual' ||
      study.first === 'bundle',
  )
  for (const key of flags)
    requireField(study[key] === null || typeof study[key] === 'boolean')
  requireField(
    Array.isArray(study.runs) && study.runs.length === template.runs.length,
  )
  for (const [i, row] of study.runs.entries()) {
    const expected = template.runs[i]!
    sameFields(row, expected)
    requireField(
      row.method === expected.method &&
        row.fixture === expected.fixture &&
        JSON.stringify(row.inputBytes) === JSON.stringify(expected.inputBytes),
    )
    requireField(
      row.outcome === null ||
        row.outcome === 'unknown' ||
        row.outcome === 0 ||
        row.outcome === 1,
    )
    for (const key of ['elapsedMs', 'steps', 'questions'] as const) {
      const n = row[key]
      requireField(
        n === null ||
          (Number.isSafeInteger(n) && n >= (key === 'questions' ? 0 : 1)),
      )
    }
  }
  return study
}

// Output fixed labels, revision IDs and checked counts. Never copy free text.
export function summarizeStudy(input: unknown) {
  const study = validate(input)
  const { revision, recipientRevision, first, runs } = study
  const lines = [
    '### Comparison handoff',
    '',
    `Source ${revision} · Recipient ${recipientRevision ?? 'unrecorded'} · First method ${first ?? 'unrecorded'}`,
    '',
    '| Method | Fixture | Input bytes | Exit | Elapsed ms | Steps | Questions |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    ...runs.map(
      (r) =>
        '| ' +
        [
          r.method,
          r.fixture,
          r.inputBytes.join(' + '),
          r.outcome,
          r.elapsedMs,
          r.steps,
          r.questions,
        ]
          .map((value) => value ?? '—')
          .join(' | ') +
        ' |',
    ),
    '',
  ]
  const finish = (reason: string) => [...lines, reason].join('\n')
  const reasons = {
    hiddenState: 'hidden state required',
    malformedLaunch: 'invalid case launched',
    unselectedRead: 'unselected file read',
    extraAccess: 'extra access required',
  }
  const unsafe = flags.filter((key) => study[key]).map((key) => reasons[key])
  if (unsafe.length)
    return finish('Stop. Reported boundary violation · ' + unsafe.join(', '))
  if (
    runs.some(
      (r) => typeof r.outcome === 'number' && r.outcome !== exit(r.fixture),
    )
  )
    return finish('Stop. The outcomes do not reproduce the fixture.')
  if (
    !first ||
    revision !== recipientRevision ||
    flags.some((key) => study[key] === null) ||
    runs.some(
      (r) =>
        typeof r.outcome !== 'number' ||
        r.steps === null ||
        r.questions === null ||
        r.elapsedMs === null,
    )
  )
    return finish(
      'Incomplete. Resolve missing observations, unknown results or a build mismatch before comparing.',
    )
  lines.push(
    'Written steps minus bundle. Positive counts favor the bundle.',
    '',
  )
  let benefit = false
  for (const fixture of ['failure', 'control'] as const) {
    const [manual, bundle] = runs.filter((r) => r.fixture === fixture)
    const delta = (key: 'elapsedMs' | 'steps' | 'questions') =>
      manual![key]! - bundle![key]!
    if (fixture === 'failure')
      benefit = delta('elapsedMs') > 0 || delta('steps') > 0
    const count = (n: number, name: string) =>
      `${n} ${name}${Math.abs(n) === 1 ? '' : 's'}`
    lines.push(
      `- ${fixture} · ${delta('elapsedMs')} ms · ${count(delta('steps'), 'step')} · ${count(delta('questions'), 'question')}`,
    )
  }
  lines.push('')
  return finish(
    benefit
      ? 'Review with the recipient. Weigh the time, setup and question counts before deciding whether to try one reviewed failure.'
      : 'Stop. The bundle saved neither time nor steps for the failure.',
  )
}

if (import.meta.main) {
  try {
    requireField(process.argv.length === 2 && !process.stdin.isTTY)
    let size = 0
    const chunks: Buffer[] = []
    for await (const chunk of process.stdin) {
      size += chunk.length
      requireField(size <= 8192)
      chunks.push(chunk)
    }
    const text = Buffer.concat(chunks).toString()
    console.log(summarizeStudy(parseObservations(text)))
  } catch {
    console.error(
      'Invalid study. Provide the generated observations.json on stdin, up to 8 KiB.',
    )
    process.exitCode = 1
  }
}
