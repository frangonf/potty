import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { once } from 'node:events'
import {
  chmodSync,
  cpSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { packReview } from '../packaging/review.mjs'
import { buildReviewLayer } from '../packaging/review-layer.mjs'
import { publishReview } from '../services/reviews/store.ts'
import {
  initializeStatic,
  staticDirectory,
  publishStagedReview,
  publishStaticBuild,
  type PublicReview,
} from '../services/reviews/static.ts'

const repository = 'demo/workshop'
const origin = 'https://static.invalid'
const sha = 'a'.repeat(40)
const digest = (bytes: Uint8Array) => hash('sha256', bytes)
function fixture(t: TestContext) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'potty-static-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const stage = join(root, 'stage'),
    directory = join(root, 'reviews'),
    app = join(root, 'app')
  mkdirSync(directory, { mode: 0o755 })
  mkdirSync(join(app, 'dist'), { recursive: true })
  mkdirSync(join(app, 'server'))
  writeFileSync(
    join(app, 'app.json'),
    JSON.stringify({
      argv: ['/usr/local/bin/node', 'index.mjs'],
      port: 8080,
      backend: ['/api'],
    }),
  )
  writeFileSync(join(app, 'dist/index.html'), '<h1>Discard me</h1>')
  writeFileSync(
    join(app, 'server/index.mjs'),
    'throw Error("untrusted code must never execute")',
  )
  const bytes = packReview(app)
  const revision = {
    repository,
    pr: 12,
    sha,
    visibility: 'public' as const,
    expiresAt: Date.now() + 60000,
  }
  const { id, metadata } = publishReview(stage, bytes, revision)
  return { root, stage, directory, bytes, revision, id, metadata }
}

test('the trusted stage must be one fresh public canonical pair with the authorized metadata ID', async (t) => {
  const { root, stage, bytes, id, metadata, revision } = fixture(t)
  const received: PublicReview[] = []
  const provider = {
    publish(pair: PublicReview) {
      received.push(pair)
    },
  }
  const deploy = (directory = stage, selected = id) =>
    publishStagedReview({ directory, id: selected, repository }, provider)
  for (const [name, change] of [
    ['private', { visibility: 'private' }],
    ['foreign', { repository: 'target/repo' }],
  ] as const) {
    const src = join(root, name)
    const other = publishReview(src, bytes, { ...revision, ...change })
    await assert.rejects(deploy(src, other.id))
  }
  await assert.rejects(deploy(stage, '../reviews'))
  await assert.rejects(deploy(stage, '1'.repeat(64)))
  const alias = join(root, 'alias')
  symlinkSync(stage, alias)
  await assert.rejects(deploy(alias))
  for (const kind of [
    'extra',
    'link',
    'hardlink',
    'truncated',
    'header',
    'changed',
  ]) {
    const bad = join(root, kind)
    cpSync(stage, bad, { recursive: true })
    const data = join(bad, id + '.bin')
    if (kind === 'extra') writeFileSync(join(bad, 'other'), 'extra')
    if (kind === 'truncated') writeFileSync(data, bytes.subarray(1))
    if (kind === 'changed') {
      const changed = Buffer.from(bytes)
      changed[changed.length - 1] = changed.at(-1)! ^ 1
      writeFileSync(data, changed)
    }
    if (kind === 'header')
      writeFileSync(join(bad, id + '.json'), JSON.stringify(metadata) + ' ')
    if (kind === 'link' || kind === 'hardlink') {
      unlinkSync(data)
      const target = join(stage, id + '.bin')
      if (kind === 'link') symlinkSync(target, data)
      else linkSync(target, data)
    }
    await assert.rejects(deploy(bad))
    if (kind === 'hardlink') unlinkSync(data)
  }
  assert.equal(received.length, 0)
  assert.equal(await deploy(), id)
  assert.equal(received.length, 1)
  assert.equal(received[0]!.id, id)
  assert.deepEqual(received[0]!.metadata, metadata)
  assert.equal(digest(received[0]!.bytes), metadata.digest)
  assert.equal(digest(received[0]!.json), id)
})

test('directory publication is immutable, read-only, scoped to initialized storage and replayable by CLI', async (t) => {
  const { directory, root, stage, id, bytes } = fixture(t)
  const provider = staticDirectory(directory, repository)
  const deploy = () =>
    publishStagedReview({ directory: stage, id, repository }, provider)
  await assert.rejects(deploy())
  assert.throws(() => initializeStatic(stage, repository))
  const alias = join(root, 'alias')
  symlinkSync(directory, alias)
  assert.throws(() => initializeStatic(alias, repository))
  chmodSync(directory, 0o777)
  assert.throws(() => initializeStatic(directory, repository))
  chmodSync(directory, 0o755)
  const run = (...args: string[]) =>
    execFileSync(process.execPath, ['services/reviews/static.ts', ...args], {
      env: { HOME: root, TMPDIR: root, PATH: process.env.PATH },
      encoding: 'utf8',
    })
  run('init', directory, repository)
  assert.throws(() => initializeStatic(directory, 'other/project'))
  assert.throws(() => staticDirectory(directory, 'other/project').expire())
  const push = () => run('deploy', directory, repository, stage, id)
  assert.match(push(), new RegExp(id))
  const committed = join(directory, id + '.json'),
    body = join(directory, id + '.bin')
  assert.equal(digest(readFileSync(committed)), id)
  assert.ok(readFileSync(body).equals(bytes))
  const before = lstatSync(body)
  assert.equal(before.mode & 0o777, 0o444)
  assert.equal(lstatSync(committed).mode & 0o777, 0o444)
  await deploy()
  assert.equal(lstatSync(body).ino, before.ino)
  assert.deepEqual(
    readdirSync(directory)
      .filter((name) => name[0] !== '.')
      .sort(),
    [id + '.bin', id + '.json'],
  )
  mkdirSync(join(directory, '.potty-writer'))
  await assert.rejects(deploy())
  assert.throws(() => provider.expire())
})

test('a symlink, extra hard link or conflicting metadata cannot replace another object or release the body', async (t) => {
  const { root, directory, stage, id } = fixture(t)
  initializeStatic(directory, repository)
  const provider = staticDirectory(directory, repository)
  const foreign = join(root, 'other')
  writeFileSync(foreign, 'existing')
  const target = join(directory, id + '.json')
  for (const conflict of ['link', 'hardlink', 'existing']) {
    if (conflict === 'link') symlinkSync(foreign, target)
    else if (conflict === 'hardlink') linkSync(foreign, target)
    else writeFileSync(target, 'existing')
    await assert.rejects(
      publishStagedReview({ directory: stage, id, repository }, provider),
    )
    assert.equal(readFileSync(foreign, 'utf8'), 'existing')
    assert.ok(!existsSync(join(directory, id + '.bin')))
    unlinkSync(target)
  }
})

test('public file layers require operator opt-in, reject collisions and expire with their review', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const { root, directory, revision } = fixture(t)
  writeFileSync(join(root, 'app/dist/vendor.js'), Buffer.alloc(10000, 65))
  const bytes = packReview(join(root, 'app'))
  const stage = join(root, 'vendor')
  const { id, metadata } = publishReview(stage, bytes, revision)
  const input = { directory: stage, repository, id }
  const index = join(directory, id + '.layers')
  initializeStatic(directory, repository)
  const store = staticDirectory(directory, repository)
  await publishStagedReview(input, store)
  assert.ok(!existsSync(index))
  const opted = staticDirectory(directory, repository, { publicLayers: true })
  writeFileSync(index, 'different')
  await assert.rejects(publishStagedReview(input, opted))
  assert.equal(readFileSync(index, 'utf8'), 'different')
  unlinkSync(index)
  await publishStagedReview(input, opted)
  await publishStagedReview(input, opted)
  assert.deepEqual(readFileSync(index), buildReviewLayer(id, metadata, bytes))
  assert.equal(lstatSync(index).mode & 0o777, 0o444)
  const linked = join(root, 'external')
  linkSync(index, linked)
  t.mock.timers.tick(60000)
  assert.equal(store.expire().removed, 0)
  assert.ok(existsSync(index))
  unlinkSync(linked)
  assert.equal(store.expire().removed, 1)
  assert.ok(!existsSync(index))
})

test('expiry is bounded and ignores private, foreign, malformed and linked content', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 100000 })
  const { root, directory, stage, id, bytes, revision } = fixture(t)
  initializeStatic(directory, repository)
  const provider = staticDirectory(directory, repository)
  await publishStagedReview({ directory: stage, id, repository }, provider)
  const other = publishReview(directory, bytes, { ...revision, pr: 13 })
  const keep = [
    publishReview(directory, bytes, { ...revision, repository: 'other/app' }),
    publishReview(directory, bytes, { ...revision, visibility: 'private' }),
    publishReview(directory, bytes, { ...revision, expiresAt: 200000 }),
    publishReview(directory, bytes, { ...revision, pr: 14 }),
  ]
  linkSync(join(directory, keep.at(-1)!.id + '.bin'), join(root, 'linked'))
  const damaged = join(directory, 'b'.repeat(64) + '.json')
  writeFileSync(damaged, 'invalid')
  assert.equal(provider.expire().removed, 0)
  t.mock.timers.tick(60000)
  await assert.rejects(
    publishStagedReview({ directory: stage, id, repository }, provider),
  )
  const first = provider.expire(1)
  assert.equal(first.removed, 1)
  assert.equal(first.more, true)
  assert.equal(provider.expire(1).removed, 1)
  assert.equal(provider.expire().removed, 0)
  assert.throws(() => provider.expire(0))
  assert.throws(() => provider.expire(99999))
  for (const ext of ['.bin', '.json']) {
    for (const entry of keep)
      assert.ok(existsSync(join(directory, entry.id + ext)))
    for (const old of [id, other.id])
      assert.ok(!existsSync(join(directory, old + ext)))
  }
  assert.equal(readFileSync(damaged, 'utf8'), 'invalid')
})

test('real stage and confirm use an anonymous loopback static site and simulated GitHub, with no transfer of API credentials', async (t) => {
  const { directory, bytes } = fixture(t)
  initializeStatic(directory, repository)
  const provider = staticDirectory(directory, repository)
  const requests: string[] = []
  let setsCookie = false
  const server = createServer((req, res) => {
    assert.equal(req.method, 'GET')
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers.cookie, undefined)
    assert.match(req.url!, /^\/reviews\/[a-f0-9]{64}\.(json|bin)$/)
    requests.push(req.url!)
    if (setsCookie) res.setHeader('Set-Cookie', 'session=synthetic')
    res.setHeader(
      'content-type',
      req.url!.endsWith('json')
        ? 'application/json'
        : 'application/octet-stream',
    )
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('cache-control', 'no-store')
    const file = readdirSync(directory).find(
      (name) => req.url === '/reviews/' + name,
    )
    assert.ok(file)
    res.end(readFileSync(join(directory, file)))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  const loopback = 'http://127.0.0.1:' + addr.port
  const created = new Date().toISOString()
  const token = 'synthetic'
  const comments: string[] = []
  let isPublic = false
  let conclusion = 'success'
  let attempt = 1
  async function send(url: string, options: RequestInit) {
    const auth = new Headers(options.headers).get('authorization')
    if (url.startsWith(origin + '/reviews/')) {
      assert.equal(auth, null)
      assert.equal(options.credentials, 'omit')
      assert.equal(options.redirect, 'error')
      return fetch(loopback + url.slice(origin.length), options)
    }
    if (url === 'https://artifact.invalid/opaque') {
      assert.equal(auth, null)
      return new Response(bytes)
    }
    assert.equal(auth, 'Bearer ' + token)
    const base = 'https://api.github.com/repos/' + repository
    assert.ok(url.startsWith(base))
    const repo = {
      id: 10,
      full_name: repository,
      visibility: isPublic ? 'public' : 'private',
      private: !isPublic,
    }
    const path = url.slice(base.length)
    if (!path) return Response.json(repo)
    if (path === '/actions/runs/600')
      return Response.json({
        id: 600,
        run_attempt: attempt,
        repository: repo,
        status: 'completed',
        event: 'pull_request',
        conclusion,
        path: '.github/workflows/review-build.yml',
        head_sha: sha,
        head_branch: 'branch',
        head_repository: { id: 5 },
        pull_requests: [{ number: 12 }],
        created_at: created,
      })
    if (path === '/pulls/12')
      return Response.json({
        state: 'open',
        number: 12,
        base: { repo },
        head: { sha, ref: 'branch', repo: { id: 5 } },
      })
    if (path === '/issues/12/comments?per_page=100&page=1')
      return Response.json([])
    if (path === '/actions/runs/600/artifacts?name=review-1.potty')
      return Response.json({
        total_count: 1,
        artifacts: [
          {
            id: 60,
            name: 'review-1.potty',
            size_in_bytes: bytes.length,
            digest: 'sha256:' + digest(bytes),
            expired: false,
          },
        ],
      })
    if (path === '/actions/artifacts/60/zip')
      return Response.redirect('https://artifact.invalid/opaque')
    assert.equal(path, '/issues/12/comments')
    assert.equal(requests.length, 2)
    assert.equal(options.method, 'POST')
    comments.push(JSON.parse(options.body as string).body)
    return Response.json({ id: 900 })
  }
  const publish = () =>
    publishStaticBuild(
      { repository, origin, token, lifetimeHours: 3, runId: '600' },
      provider,
      send,
    )
  await assert.rejects(publish())
  assert.equal(requests.length, 0)
  isPublic = true
  setsCookie = true
  await assert.rejects(publish())
  assert.equal(comments.length, 0)
  assert.equal(requests.length, 1)
  requests.length = 0
  setsCookie = false
  const result = await publish()
  assert.equal(result.status, 'ready')
  assert.equal(comments.length, 1)
  assert.ok(comments[0]!.includes(origin + '/?review=' + result.id))
  const switched = await publishStaticBuild(
    { repository, origin, token, lifetimeHours: 3, runId: '600' },
    {
      publish(review) {
        provider.publish(review)
        attempt++
      },
    },
    send,
  )
  assert.equal(switched.status, 'stale')
  assert.equal(comments.length, 1)
  assert.equal(requests.length, 2)
  conclusion = 'failure'
  assert.equal((await publish()).status, 'failed')
  assert.match(comments[1]!, /preview unavailable/)
  assert.doesNotMatch(comments[1]!, /\?review=/)
  assert.deepEqual(requests, [
    '/reviews/' + result.id + '.json',
    '/reviews/' + result.id + '.bin',
  ])
})

test('only an operator-controlled default-branch workflow can deploy a staged public pair', () => {
  const workflow = readFileSync(
    'examples/review-ci/static/review-publish.yml',
    'utf8',
  )
  assert.match(workflow, /^permissions: \{\}$/m)
  assert.match(workflow, /github\.event\.repository\.default_branch/)
  assert.match(workflow, /environment: potty-static-publisher/)
  assert.match(workflow, /runs-on: ubuntu-24\.04/)
  assert.match(workflow, /id-token: write/)
  assert.match(workflow, /configure-aws-credentials@[a-f0-9]{40}/)
  assert.match(workflow, /output-env-credentials: false/)
  assert.match(workflow, /actions\/setup-node@[a-f0-9]{40}/)
  assert.doesNotMatch(
    workflow,
    /pull_request:|workflow_run:|actions\/checkout|secrets\.|POTTY_PUBLISH_KEY|\b(npm|pnpm|npx)\b/,
  )
  const [discovery, publication] = workflow.split('\n  publish:\n')
  assert(discovery && publication)
  assert.match(discovery, /vars\.POTTY_AUTO_PUBLISH == 'true'/)
  assert.match(discovery, /mode: select/)
  assert.match(discovery, /pull-requests: read/)
  assert.doesNotMatch(discovery, /: write|id-token|configure-aws|environment:/)
  assert.match(publication, /needs: select/)
  assert.match(publication, /max-parallel: 1/)
  assert.match(publication, /fromJSON\(needs.select.outputs.builds\)/)
  assert.match(publication, /name: .*matrix\.build\.id.*matrix\.build\.attempt/)
  assert.match(
    publication,
    /mode: stage[\s\S]+expected-attempt: \$\{\{ matrix\.build\.attempt \}\}/,
  )
  assert.match(
    publication,
    /mode: confirm[\s\S]+expected-attempt: \$\{\{ steps\.stage\.outputs\.attempt \}\}/,
  )
  assert.match(
    publication,
    /mode: confirm[\s\S]+staged-id: \$\{\{ steps\.stage\.outputs\.id \}\}/,
  )
  assert.equal(
    publication.match(/run-id: \$\{\{ matrix.build.id \}\}/g)?.length,
    2,
  )
  assert.match(
    workflow,
    /mode: stage[\s\S]+aws s3api put-object[\s\S]+mode: confirm/,
  )
  assert.match(workflow, /REVIEW_ID: \$\{\{ steps\.stage\.outputs\.id \}\}/)
  const config = readFileSync(
    'examples/review-ci/static/reviews.nginx.conf',
    'utf8',
  )
  assert.match(config, /\$http_cookie/)
  assert.match(config, /\$http_authorization/)
  assert.match(config, /X-Content-Type-Options nosniff/)
  assert.match(config, /application\/octet-stream bin/)
  assert.match(config, /disable_symlinks on/)
})
test('hosted static publication never overwrites a key and accepts only byte-identical retries', (t) => {
  const { root, stage, id } = fixture(t)
  const workflow = readFileSync(
    'examples/review-ci/static/review-publish.yml',
    'utf8',
  )
  const body = workflow
    .split('      - name: Upload the immutable pair')[1]
    ?.split('      - name: Confirm')[0]
    ?.split('        run: |')[1]
  assert.ok(body)
  assert.doesNotMatch(body, /\$\{\{/)
  writeFileSync(
    join(root, 'package.json'),
    '{"private":true,"type":"commonjs"}',
  )
  const log = join(root, 'log')
  function tool(name: string, source: string) {
    writeFileSync(join(root, name), '#!' + process.execPath + '\n' + source, {
      mode: 0o700,
    })
  }
  tool(
    'aws',
    `
    const fs = require('node:fs')
    const args = process.argv.slice(2)
    fs.appendFileSync(process.env.LOG,JSON.stringify(args)+'\\n')
    if(process.env.RETRY)process.exit(1)
  `,
  )
  tool(
    'curl',
    `
    const fs = require('node:fs')
    const url = new URL(process.argv.at(-1))
    if (url.origin !== 'https://static.invalid') process.exit(1)
    if(process.env.RETRY==='bad') process.stdout.write('corrupt')
    else process.stdout.write(fs.readFileSync(process.env.STAGE+'/'+url.pathname.split('/').at(-1)))
  `,
  )
  function run(
    RETRY = '',
    REVIEW_ID = id,
    BUCKET = 'demo-bucket',
    options = '-eu',
  ) {
    writeFileSync(log, '')
    execFileSync(
      'bash',
      ['--noprofile', '--norc', options, '-o', 'pipefail', '-c', body!],
      {
        env: {
          PATH: root + ':' + process.env.PATH,
          HOME: root,
          STAGE: stage,
          BUCKET,
          PUBLIC_ORIGIN: origin,
          RETRY,
          REVIEW_ID,
          LOG: log,
        },
        cwd: root,
        stdio: 'pipe',
        timeout: 10000,
      },
    )
    return readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((s) => JSON.parse(s) as string[])
  }
  for (const retry of ['', 'good']) {
    const calls = run(retry)
    assert.equal(calls.length, 2)
    for (const [i, args] of calls.entries()) {
      assert.deepEqual(args.slice(0, 2), ['s3api', 'put-object'])
      const arg = (key: string) => args[args.indexOf('--' + key) + 1]
      const name = id + (i ? '.json' : '.bin')
      assert.equal(arg('bucket'), 'demo-bucket')
      assert.equal(arg('key'), 'reviews/' + name)
      assert.equal(arg('body'), join(stage, name))
      assert.equal(arg('if-none-match'), '*')
      assert.equal(
        arg('content-type'),
        i ? 'application/json' : 'application/octet-stream',
      )
      assert.equal(arg('content-disposition'), 'attachment')
      assert.equal(arg('cache-control'), 'no-store')
      assert.equal(arg('checksum-algorithm'), 'SHA256')
    }
  }
  assert.throws(() => run('bad'))
  assert.equal(readFileSync(log, 'utf8').trim().split('\n').length, 1)
  // Bash 3.2 on macOS does not apply errexit to [[ ]]. Without errexit the
  // guards must still stop the upload in every version.
  for (const options of ['-eu', '-u']) {
    for (const [name, bucket] of [
      ['../other', 'demo-bucket'],
      [id, 'Demo/bucket'],
    ]) {
      assert.throws(() => run('', name, bucket, options))
      assert.equal(readFileSync(log, 'utf8'), '')
    }
  }
})
