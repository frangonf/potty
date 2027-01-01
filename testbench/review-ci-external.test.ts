import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { packReview, reviewMetadata } from '../packaging/review.mjs'

const read = (path: string) => readFileSync(path, 'utf8')
const example = 'examples/review-ci'
const build = read(example + '/review-build.yml')
const publish = read(example + '/review-publish.yml')
const hosted = read(example + '/static/review-publish.yml')
const action = '.github/actions/potty-preview'
const description = read(action + '/action.yml')
const digest = (bytes: Uint8Array) => hash('sha256', bytes)

function actionOutputs(path: string) {
  return Object.fromEntries(
    read(path)
      .trim()
      .split('\n')
      .map((line) => [
        line.slice(0, line.indexOf('=')),
        line.slice(line.indexOf('=') + 1),
      ]),
  )
}

// Read only the literal bash steps and direct input bindings used by this
// composite. Reject a changed shape instead of simulating a different job.
function runStep(
  step: string,
  cwd: string,
  env: Record<string, string>,
  inputs: Record<string, string> = {},
) {
  const run = /^ +run: (.+)$/m.exec(step)
  assert.ok(run)
  const script =
    run[1] === '|' ? step.slice(run.index + run[0].length).trimEnd() : run[1]!
  const bindings = Object.fromEntries(
    Array.from(
      step.matchAll(/^ +([A-Z_]+): \$\{\{ inputs\.([a-z-]+) \}\}$/gm),
      ([, key, input]) => {
        assert(Object.hasOwn(inputs, input!), input)
        return [key!, inputs[input!]!]
      },
    ),
  )
  return execFileSync(
    'bash',
    ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', script],
    {
      cwd,
      env: { ...env, ...bindings },
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 20000,
    },
  )
}

test('standalone templates isolate publisher setup, permissions and secret use', () => {
  for (const workflow of [build, publish]) {
    assert.match(workflow, /^permissions: \{\}$/m)
    assert.match(workflow, /actions\/setup-node@[0-9a-f]{40}/)
    assert.match(workflow, /package-manager-cache: false/)
    assert.doesNotMatch(
      workflow,
      /nix\/|examples\/|pull_request_target|workflow_run:/,
    )
    assert.match(
      workflow,
      /frangonf\/potty\/\.github\/actions\/potty-preview@[0-9a-f]{40}/,
    )
  }
  const uses = (workflow: string) =>
    Array.from(
      workflow.matchAll(
        /uses: frangonf\/potty\/\.github\/actions\/potty-preview@([a-f0-9]{40}) # potty-preview-v[0-9.]+$/gm,
      ),
      (m) => m[1],
    )
  const [pin] = uses(build)
  assert.ok(pin)
  assert.deepEqual(uses(build), [pin])
  assert.deepEqual(uses(publish), [pin])
  assert.deepEqual(uses(hosted), [pin, pin, pin])
  for (const [workflow, count] of [
    [publish, 1],
    [hosted, 3],
  ] as const) {
    assert.equal(
      workflow.match(/runtimes: .*vars\.POTTY_REVIEW_RUNTIMES/g)?.length,
      count,
    )
  }
  assert.match(build, /persist-credentials: false/)
  assert.match(build, /ref: \$\{\{ github.event.pull_request.head.sha \}\}/)
  assert.doesNotMatch(build, /secrets\.|: write|POTTY_GITHUB_TOKEN/)
  assert.doesNotMatch(
    publish,
    /actions\/checkout|npm (ci|install)|pnpm |uses: \.\//,
  )
  assert.match(publish, /environment: potty-review-publisher/)
  assert.match(
    publish,
    /POTTY_PUBLISH_KEY: \$\{\{ secrets\.POTTY_PUBLISH_KEY \}\}/,
  )
  assert.match(publish, /POTTY_GITHUB_TOKEN: \$\{\{ github\.token \}\}/)
  for (const key of ['status', 'id', 'url', 'runs', 'attempt', 'builds'])
    assert(
      description.includes('value: ${{ steps.review.outputs.' + key + ' }}'),
    )
})

function chooseBuild(
  workflow: string,
  cwd: string,
  event: string,
  runId: string,
  attempt = '',
) {
  const [guard] = workflow.split(/^      - /m).slice(1)
  assert.ok(guard)
  assert.match(guard, /^        id: selection$/m)
  assert.doesNotMatch(guard.split('run: |')[1]!, /\$\{\{/)
  const output = join(cwd, 'selection')
  writeFileSync(output, '')
  runStep(
    guard,
    cwd,
    {
      PATH: process.env.PATH!,
      HOME: cwd,
      TMPDIR: cwd,
      GITHUB_EVENT_NAME: event,
      GITHUB_OUTPUT: output,
    },
    { 'run-id': runId, 'expected-attempt': attempt },
  )
  return actionOutputs(output)
}

test('only the schedule can request a poll, dispatch selects exactly one positive decimal build', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'potty-dispatch-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const manual = 'workflow_dispatch'
  const invalid = [
    'recent',
    '0',
    '01',
    '+1',
    '1e2',
    ' 78',
    '78\n',
    '78\nrun-id=recent',
    '9007199254740992',
  ]
  for (const workflow of [publish, hosted]) {
    assert.ok(
      workflow.includes('run-id: ${{ steps.selection.outputs.run-id }}'),
    )
    assert.match(workflow, /vars\.POTTY_AUTO_PUBLISH == 'true'/)
    assert.deepEqual(chooseBuild(workflow, root, 'schedule', '', ''), {
      'run-id': 'recent',
    })
    assert.deepEqual(chooseBuild(workflow, root, manual, '78'), {
      'run-id': '78',
      ...(workflow === publish ? { 'expected-attempt': '' } : {}),
    })
    assert.throws(() => chooseBuild(workflow, root, 'push', '78'))
    for (const id of ['', ...invalid]) {
      assert.throws(() => chooseBuild(workflow, root, manual, id))
      assert.equal(read(join(root, 'selection')), '')
    }
  }
  assert.match(
    publish,
    /^      expected-attempt:\n.*\n        required: false\n        type: string$/m,
  )
  assert.ok(
    publish.includes(
      'expected-attempt: ${{ steps.selection.outputs.expected-attempt }}',
    ),
  )
  for (const attempt of invalid) {
    assert.throws(() => chooseBuild(publish, root, manual, '78', attempt))
    assert.equal(read(join(root, 'selection')), '')
  }
})

test('fresh JS repository builds offline, runs the copied composite and publishes only the verified artifact from an empty checkout', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'potty-external-ci-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'disposable repo')
  const checkout = join(root, 'build action')
  const publisher = join(root, 'trusted action')
  const runner = join(root, 'build temp')
  const owner = join(root, 'trusted job')
  const files = join(root, 'artifacts')
  for (const dir of [runner, owner, files]) mkdirSync(dir)
  cpSync(example + '/project', repo, {
    recursive: true,
    filter: (path) =>
      !['node_modules', 'review-output'].includes(basename(path)),
  })
  // GitHub installs a remote action separately from the consumer's checkout.
  for (const file of [
    action + '/action.yml',
    'packaging/review.mjs',
    'packages/session/src/node/review.mjs',
    'packages/protocol/src/files.ts',
    'packages/protocol/src/review.ts',
    'services/reviews/github.ts',
    'services/reviews/probe-result.ts',
    'services/reviews/store.ts',
  ]) {
    cpSync(file, join(checkout, file))
  }
  writeFileSync(
    join(checkout, 'package.json'),
    '{"type":"module","private":true}',
  )
  cpSync(checkout, publisher, { recursive: true })
  writeFileSync(
    join(checkout, 'services/reviews/github.ts'),
    "throw Error('reused a build runner')",
  )
  const env = {
    PATH: process.env.PATH!,
    LANG: 'C.UTF-8',
    HOME: runner,
    TMPDIR: runner,
    npm_config_offline: 'true',
    npm_config_cache: join(runner, 'cache'),
    GITHUB_ACTION_PATH: join(checkout, action),
    RUNNER_TEMP: runner,
    GITHUB_EVENT_NAME: 'pull_request',
    GITHUB_RUN_ATTEMPT: '1',
  }
  const install = build
    .split(/^      - /m)
    .find((step) => step.includes('npm ci'))
  assert.ok(install)
  assert.ok(!existsSync(join(repo, 'node_modules')))
  runStep(install, repo, env)
  const directory = /^          directory: (\S+)$/m.exec(build)?.[1]
  assert.ok(directory)
  const input = join(repo, directory)
  assert.deepEqual(readdirSync(input).sort(), ['app.json', 'dist', 'server'])
  assert.match(read(join(input, 'dist/index.html')), /Workshop tasks/)
  const db = new DatabaseSync(join(input, 'server/seed.db'), { readOnly: true })
  try {
    assert.deepEqual(
      db
        .prepare('SELECT label FROM tasks ORDER BY id')
        .all()
        .map((row) => row.label),
      ['Oil the chain', 'Test the lights'],
    )
  } finally {
    db.close()
  }
  for (const file of ['dist/app.mjs', 'server/server.mjs'])
    execFileSync(process.execPath, ['--check', join(input, file)], { env })
  const [, pack, upload, deliver] = read(
    join(checkout, action, 'action.yml'),
  ).split(/^    - name: /m)
  assert.ok(pack && upload && deliver)
  assert.match(pack, /if: inputs.mode == 'build'/)
  assert.match(upload, /archive: false/)
  assert.match(upload, /retention-days: 1/)
  assert.match(deliver, /if: inputs.mode != 'build'/)
  assert.throws(() =>
    runStep(pack, repo, { ...env, GITHUB_EVENT_NAME: 'push' }, { directory }),
  )
  assert.throws(() =>
    runStep(pack, repo, { ...env, GITHUB_RUN_ATTEMPT: '../1' }, { directory }),
  )
  runStep(pack, repo, env, { directory })
  runStep(pack, repo, { ...env, GITHUB_RUN_ATTEMPT: '2' }, { directory })
  assert.ok(existsSync(join(runner, 'review-2.potty')))
  assert.ok(
    upload.includes(
      'path: ${{ runner.temp }}/review-${{ github.run_attempt }}.potty',
    ),
  )
  const uploaded = 'review-1.potty'
  const file = join(files, uploaded)
  cpSync(join(runner, uploaded), file)
  const bytes = readFileSync(file)
  assert.ok(bytes.equals(packReview(input)))
  const outputs = join(owner, 'results')
  const mode = /^          mode: (\S+)$/m.exec(publish)?.[1]
  assert.equal(mode, 'publish')
  const trusted = {
    HOME: owner,
    TMPDIR: owner,
    PATH: process.env.PATH!,
    GITHUB_ACTION_PATH: join(publisher, action),
    NODE_OPTIONS:
      '--import=' +
      pathToFileURL(resolve('testbench/review-ci-github.ts')).href,
    GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REPOSITORY: 'example/workshop',
    GITHUB_OUTPUT: outputs,
    POTTY_GITHUB_TOKEN: 'synthetic-github',
    POTTY_PUBLISH_KEY: 'e'.repeat(64),
    FIXTURE_STORE: files,
    FIXTURE_CREATED: String(Date.now() - 10_000),
  }
  const origin = 'https://reviews.test'
  const inputs = {
    mode,
    'run-id': '78',
    origin,
    'lifetime-hours': '6',
    runtimes: 'node',
    directory: '',
    base: 'f'.repeat(64),
    'probe-report': '',
    'probe-image': '',
    'expected-attempt': '',
    'staged-id': '',
  }
  if (process.env.POTTY_REVIEW_CI_PROBE === '1') {
    // This job sees only a canonical local file, the SDK and the pinned image.
    const { trustedImage } = await import('../packaging/review-images.mjs')
    const { source, profile } = trustedImage('node')
    const { dirname, resolve } = await import('node:path')
    const { chromium } = await import('playwright-core')
    const { realpathSync } = await import('node:fs')
    const report = execFileSync(
      process.execPath,
      [
        'testbench/review-compat-probe.ts',
        '--artifact',
        realpathSync(file),
        '--sha256',
        digest(bytes),
        '--runtime',
        'node',
      ],
      {
        encoding: 'utf8',
        timeout: 145000,
        env: {
          TMPDIR: runner,
          PATH: process.env.PATH,
          HOME: runner,
          LANG: 'C.UTF-8',
          CHROME: process.env.CHROME,
          PLAYWRIGHT_BROWSERS_PATH:
            process.env.PLAYWRIGHT_BROWSERS_PATH ??
            resolve(chromium.executablePath(), '../../..'),
          POTTY_BRANCH_BASE: dirname(source),
        },
      },
    )
    inputs['probe-report'] = report.trim()
    inputs['probe-image'] = profile.sha256
  }
  assert.deepEqual(readdirSync(owner), [])
  for (const selection of ['recent', '78']) {
    const output = join(owner, 'selection-' + selection)
    const event = selection === 'recent' ? 'schedule' : 'workflow_dispatch'
    const request = chooseBuild(
      hosted,
      owner,
      event,
      selection === 'recent' ? '' : selection,
    )
    const { POTTY_PUBLISH_KEY: _, ...unprivileged } = trusted
    runStep(
      deliver,
      owner,
      {
        ...unprivileged,
        FIXTURE_PUBLIC: '1',
        GITHUB_OUTPUT: output,
        GITHUB_EVENT_NAME: event,
      },
      {
        ...inputs,
        mode: 'select',
        ...request,
        'probe-report': '',
        'probe-image': '',
        base: '',
      },
    )
    assert.equal(
      read(output),
      'runs=["78"]\nbuilds=[{"id":"78","attempt":"1"}]\n',
    )
  }
  const { POTTY_PUBLISH_KEY: _, ...unprivileged } = trusted
  const staged = join(owner, 'staged')
  mkdirSync(staged)
  const deploy = (
    mode: string,
    filename: string,
    expectedAttempt: string,
    stagedId = '',
  ) => {
    const output = join(owner, filename)
    runStep(
      deliver,
      owner,
      { ...unprivileged, FIXTURE_STATIC: staged, GITHUB_OUTPUT: output },
      {
        ...inputs,
        mode,
        'probe-report': '',
        'probe-image': '',
        base: '',
        directory: mode === 'stage' ? staged : '',
        'expected-attempt': expectedAttempt,
        'staged-id': stagedId,
      },
    )
    return actionOutputs(output)
  }
  const receipt = deploy('stage', 'stage-output', '1')
  assert.equal(receipt.status, 'staged')
  assert.equal(receipt.attempt, '1')
  assert.match(receipt.id!, /^[a-f0-9]{64}$/)
  assert.deepEqual(readdirSync(staged).sort(), [
    receipt.id + '.bin',
    receipt.id + '.json',
  ])
  assert.throws(() => deploy('confirm', 'no-id', '1'))
  assert.throws(() => deploy('confirm', 'bad-attempt', '01', receipt.id))
  assert.equal(
    deploy('confirm', 'wrong-id', '1', 'b'.repeat(64)).status,
    'stale',
  )
  assert.equal(
    deploy('confirm', 'wrong-attempt', '2', receipt.id).status,
    'stale',
  )
  const confirmation = deploy(
    'confirm',
    'confirmation',
    receipt.attempt!,
    receipt.id,
  )
  assert.equal(confirmation.status, 'ready')
  assert.equal(confirmation.id, receipt.id)
  const ambiguous = join(owner, 'ambiguous')
  runStep(
    deliver,
    owner,
    { ...trusted, FIXTURE_FULL_PAGE: '1', GITHUB_OUTPUT: ambiguous },
    inputs,
  )
  assert.equal(read(ambiguous), 'status=stale\n')
  assert.deepEqual(readdirSync(files), ['review-1.potty'])
  const manual = (attempt: string) =>
    chooseBuild(publish, owner, trusted.GITHUB_EVENT_NAME, '78', attempt)
  const changed = join(owner, 'changed')
  runStep(
    deliver,
    owner,
    { ...trusted, GITHUB_OUTPUT: changed },
    { ...inputs, ...manual('2') },
  )
  assert.equal(read(changed), 'status=stale\n')
  assert.deepEqual(readdirSync(files), ['review-1.potty'])
  const log = runStep(deliver, owner, trusted, { ...inputs, ...manual('1') })
  const output = actionOutputs(outputs)
  assert.equal(output.status, 'ready')
  const raw = readFileSync(join(files, 'receipt.json'))
  const metadata = reviewMetadata(JSON.parse(raw.toString('utf8')))
  assert.equal(digest(raw), output.id)
  assert.equal(metadata.repository, trusted.GITHUB_REPOSITORY)
  assert.equal(metadata.pr, 25)
  assert.equal(metadata.sha, 'c'.repeat(40))
  assert.equal(metadata.digest, digest(bytes))
  assert.equal(metadata.bytes, bytes.length)
  assert.equal(metadata.visibility, 'private')
  assert.equal(
    output.url,
    origin + '/?review=' + output.id + '&base=' + inputs.base,
  )
  const comment = read(join(files, 'comment'))
  assert.ok(comment.includes(output.url!))
  assert.ok(
    comment.includes(
      inputs['probe-report']
        ? 'Chromium startup check passed'
        : 'Browser startup untested',
    ),
  )
  for (const secret of [
    trusted.POTTY_GITHUB_TOKEN,
    trusted.POTTY_PUBLISH_KEY,
    'synthetic-ticket',
  ]) {
    assert.ok(![comment, log, read(outputs)].join(' ').includes(secret))
    assert.ok(!bytes.includes(secret))
  }
  if (process.env.POTTY_REVIEW_CI_BROWSER === '1') {
    const { openPublishedFixture } = await import('./review-ci-browser.ts')
    await openPublishedFixture(output.id!, raw, bytes, comment)
  }
})
