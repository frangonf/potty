import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { hash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { writeNotes } from '../examples/branch/build.mjs'
import { packReview, reviewMetadata } from '../packaging/review.mjs'
import { cleanupReviews, publishReview } from '../services/reviews/store.ts'
import { reviewServer } from '../services/reviews/server.ts'
import {
  handleRun,
  publishBuilds,
  selectPublicBuilds,
} from '../services/reviews/github.ts'

const repository = 'example/notes'
const sha = 'a'.repeat(40)
const pr = 12
const origin = 'https://review.invalid'
const digest = (data: Uint8Array) => hash('sha256', data)
const key = () => randomBytes(32).toString('hex')
const identity = (visibility: 'private' | 'public' = 'private') => ({
  repository,
  sha,
  pr,
  expiresAt: Date.now() + 60_000,
  visibility,
})

function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), 'potty-review-test-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const input = join(temp, 'input')
  const directory = join(temp, 'reviews')
  mkdirSync(join(input, 'dist'), { recursive: true })
  mkdirSync(join(input, 'server'))
  writeFileSync(
    join(input, 'app.json'),
    JSON.stringify({
      argv: ['/usr/local/bin/node', 'server.mjs'],
      port: 3000,
      backend: ['/api'],
    }),
  )
  writeFileSync(join(input, 'dist/index.html'), '<p>Fixture</p>')
  writeFileSync(join(input, 'server/server.mjs'), 'throw Error("do not run")')
  const bytes = Buffer.from(packReview(input))
  return { directory, bytes }
}

test('Review metadata binds the exact binary and PR. Retries never overwrite different files', (t) => {
  const { directory, bytes } = fixture(t)
  const target = identity('public')
  const { id, metadata, runtime } = publishReview(directory, bytes, target)
  assert.equal(runtime, 'node')
  assert.deepEqual(metadata, {
    version: 1,
    ...target,
    digest: digest(bytes),
    bytes: bytes.length,
  })
  assert.equal(id, digest(readFileSync(join(directory, id + '.json'))))
  assert.deepEqual(readFileSync(join(directory, id + '.bin')), bytes)
  assert.equal(publishReview(directory, bytes, target).id, id)
  const later = publishReview(directory, bytes, {
    ...target,
    pr: 13,
    expiresAt: target.expiresAt + 60000,
  })
  const untouched = join(directory, 'untouched.json')
  writeFileSync(untouched, '{}')
  assert.equal(cleanupReviews(directory, target.expiresAt), 1)
  assert.deepEqual(
    readdirSync(directory).sort(),
    [later.id + '.bin', later.id + '.json', 'untouched.json'].sort(),
  )
  writeFileSync(join(directory, later.id + '.bin'), 'different')
  assert.throws(() => publishReview(directory, bytes, later.metadata))
  assert.equal(
    readFileSync(join(directory, later.id + '.bin'), 'utf8'),
    'different',
  )
})

test('No write for bad review bytes, identity, lifetime or URL', (t) => {
  const { directory, bytes } = fixture(t)
  assert.throws(() =>
    publishReview(directory, Buffer.from('invalid'), identity()),
  )
  for (const field of [
    { sha: '../evil' },
    { pr: 0 },
    { repository: 'a/b/..' },
    { expiresAt: Date.now() - 1 },
    { expiresAt: Date.now() + 864000000 },
  ]) {
    assert.throws(() =>
      publishReview(directory, bytes, { ...identity(), ...field }),
    )
  }
  const opts = {
    directory,
    repository,
    origin,
    readKey: key(),
    publishKey: key(),
  }
  assert.throws(() => reviewServer({ ...opts, publishKey: opts.readKey }))
  assert.throws(() =>
    reviewServer({ ...opts, origin: 'http://review.invalid' }),
  )
  assert.throws(() => reviewServer({ ...opts, origin: origin + '/x' }))
})

async function proxy(t: TestContext, directory: string) {
  const readKey = key(),
    publishKey = key()
  let now = Date.now()
  const server = reviewServer(
    { directory, repository, origin, readKey, publishKey },
    () => now,
  )
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const base = 'http://127.0.0.1:' + address.port
  function request(path: string, token: string, init?: RequestInit) {
    return fetch(base + path, {
      ...init,
      headers: { authorization: 'Bearer ' + token, ...init?.headers },
    })
  }
  return {
    readKey,
    publishKey,
    request,
    expire: () => {
      now += 8 * 86400000
    },
  }
}

test('Repository-scoped private reads require a separate proxy credential for both files and expire before collection', async (t) => {
  const { directory, bytes } = fixture(t)
  const { request, readKey, publishKey, expire } = await proxy(t, directory)
  const { id } = publishReview(directory, bytes, identity())
  const path = '/reviews/' + id
  for (const suffix of ['.bin', '.json']) {
    for (const wrong of ['', key(), publishKey])
      assert.equal((await request(path + suffix, wrong)).status, 403)
    assert.equal(
      (
        await request(path + suffix, readKey, {
          headers: { origin: 'https://preview.invalid' },
        })
      ).status,
      403,
    )
    const result = await request(path + suffix, readKey)
    assert.equal(result.status, 200)
    assert.equal(result.headers.get('cache-control'), 'private, no-store')
    assert.equal(result.headers.get('x-content-type-options'), 'nosniff')
    assert.deepEqual(
      Buffer.from(await result.arrayBuffer()),
      readFileSync(join(directory, id + suffix)),
    )
  }
  assert.equal((await request(path, readKey, { method: 'DELETE' })).status, 403)
  const other = publishReview(directory, bytes, {
    ...identity(),
    repository: 'another/repo',
  })
  assert.equal(
    (await request('/reviews/' + other.id + '.bin', readKey)).status,
    404,
  )
  writeFileSync(join(directory, id + '.bin'), 'tampered')
  assert.equal((await request(path + '.bin', readKey)).status, 404)
  expire()
  assert.equal((await request(path + '.json', readKey)).status, 404)
})

function buildEvent() {
  const base = {
    id: 99,
    full_name: repository,
    visibility: 'private',
    private: true,
  }
  return {
    action: 'completed',
    repository: base,
    workflow_run: {
      id: 87,
      run_attempt: 1,
      event: 'pull_request',
      status: 'completed',
      conclusion: 'success',
      path: '.github/workflows/review-build.yml',
      repository: base,
      head_repository: { id: 123 },
      head_sha: sha,
      head_branch: 'topic',
      created_at: new Date().toISOString(),
      pull_requests: [{ number: pr }],
    },
  }
}

async function github(t: TestContext, packed?: Buffer) {
  const { directory, bytes: fixtureBytes } = fixture(t)
  const bytes = packed ?? fixtureBytes
  const { readKey, publishKey, request } = await proxy(t, directory)
  const event = buildEvent()
  const token = key()
  const config = { origin, repository, token, publishKey, lifetimeHours: 1 }
  const artifact = {
    id: 48,
    name: 'review-1.potty',
    size_in_bytes: bytes.length,
    expired: false,
    digest: 'sha256:' + digest(bytes),
  }
  const pull = {
    state: 'open',
    number: pr,
    head: { sha, repo: { id: 123 }, ref: 'topic' },
    base: { repo: { id: 99 } },
  }
  const writes: string[] = []
  const comments = [
    {
      id: 38,
      user: { login: 'contributor', type: 'User' },
      body: '<!-- potty-review:v1 1 -->',
    },
  ]
  let staleOnUpload = false
  async function send(url: string, options: RequestInit = {}) {
    assert.ok(['error', 'manual'].includes(options.redirect!))
    const { hostname, pathname } = new URL(url)
    const auth = new Headers(options.headers).get('authorization')
    if (hostname === 'artifact.invalid') {
      assert.equal(auth, null)
      return new Response(new Uint8Array(bytes))
    }
    if (hostname === 'review.invalid' && !options.method) {
      assert.equal(auth, null)
      assert.match(pathname, /^\/reviews\/[a-f0-9]{64}\.(bin|json)$/)
      return new Response(
        readFileSync(join(directory, pathname.slice('/reviews/'.length))),
        {
          headers: {
            'content-type': pathname.endsWith('.json')
              ? 'application/json'
              : 'application/octet-stream',
            'x-content-type-options': 'nosniff',
            'cache-control': 'no-store',
          },
        },
      )
    }
    if (hostname === 'review.invalid') {
      assert.equal(auth, 'Bearer ' + publishKey)
      writes.push(options.method + ' ' + pathname)
      if (staleOnUpload) pull.head.sha = 'd'.repeat(40)
      return request(pathname, publishKey, options)
    }
    assert.equal(auth, 'Bearer ' + token)
    assert.equal(hostname, 'api.github.com')
    const prefix = '/repos/' + repository
    assert.ok(pathname.startsWith(prefix))
    const route = pathname.slice(prefix.length)
    if (route === '') return Response.json(event.repository)
    if (route === '/actions/runs/' + event.workflow_run.id)
      return Response.json(event.workflow_run)
    if (route === '/actions/workflows/review-build.yml/runs')
      return Response.json({ workflow_runs: [event.workflow_run] })
    if (route === '/pulls/12') return Response.json(pull)
    if (route === '/commits/' + sha + '/pulls') return Response.json([pull])
    if (route === '/actions/runs/' + event.workflow_run.id + '/artifacts')
      return Response.json({ total_count: 1, artifacts: [artifact] })
    if (route === '/actions/artifacts/48/zip')
      return Response.redirect('https://artifact.invalid/ticket')
    if (
      route === '/issues/12/comments' &&
      (!options.method || options.method === 'GET')
    )
      return Response.json(comments)
    if (route === '/issues/12/comments' || route === '/issues/comments/39') {
      writes.push(options.method + ' ' + route)
      const { body } = JSON.parse(options.body as string)
      comments[1] = {
        id: 39,
        user: { login: 'github-actions[bot]', type: 'Bot' },
        body,
      }
      return Response.json(comments[1])
    }
    throw Error('Unexpected request ' + route)
  }
  return {
    config,
    event,
    pull,
    artifact,
    comments,
    writes,
    directory,
    send,
    run: () => handleRun(event, config, send),
    race: () => {
      staleOnUpload = true
    },
    request,
    readKey,
  }
}

test('Only an exact, complete offline report can label a verified artifact as started', async (t) => {
  const gh = await github(t)
  const probeImage = 'b'.repeat(64)
  const report = {
    version: 1,
    sha256: gh.artifact.digest.slice(7),
    bytes: gh.artifact.size_in_bytes,
    protocol: 1,
    runtime: 'node',
    imageSha256: probeImage,
    services: 1,
    checked: 1,
    healthChecks: 0,
    developmentSkipped: false,
    startupMs: 1234,
    readinessMs: 21,
    documentMs: 120,
    phase: 'complete',
    status: 'passed',
    cleaned: true,
    durationMs: 1500,
  }
  const submit = (probeReport: string, pin = probeImage) =>
    handleRun(gh.event, { ...gh.config, probeReport, probeImage: pin }, gh.send)
  for (const entry of [
    { sha256: 'f'.repeat(64) },
    { version: 2 },
    { imageSha256: 'c'.repeat(64) },
    { bytes: 1 },
    { runtime: 'fastapi' },
    { services: 2 },
    { checked: 0 },
    { developmentSkipped: true },
    { healthChecks: 1 },
    { startupMs: 90000 },
    { phase: 'failed' },
    { status: 'failed' },
    { cleaned: false },
    { untrusted: '[Redirect](https://unsafe.invalid)' },
    { durationMs: 0 },
    { documentMs: -1 },
  ]) {
    await assert.rejects(submit(JSON.stringify({ ...report, ...entry })))
  }
  for (const raw of [
    '',
    'not json',
    'false',
    '[]',
    '{"sha256":"ok"}',
    'x'.repeat(2049),
  ]) {
    await assert.rejects(submit(raw))
  }
  const probeReport = JSON.stringify(report)
  await assert.rejects(submit(probeReport, ''))
  await assert.rejects(
    publishBuilds({ ...gh.config, probeReport, probeImage }, 'recent', gh.send),
  )
  assert.deepEqual(gh.writes, ['POST /issues/12/comments'])
  assert.match(gh.comments[1]!.body, /startup check could not be verified/)
  assert.doesNotMatch(gh.comments[1]!.body, /Redirect|unsafe\.invalid/)
  assert.equal((await submit(probeReport)).status, 'ready')
  const body = gh.comments[1]!.body
  assert.match(body, /Chromium startup check passed/)
  assert.match(body, /1.23 s/)
  assert.ok(!body.includes('untested'))
})

test('A trusted workflow issues a digest-bound private link and updates only its own comment', async (t) => {
  const gh = await github(t)
  const { id } = await gh.run()
  assert.match(id!, /^[a-f0-9]{64}$/)
  assert.ok(gh.comments[1]!.body.includes(origin + '/?review=' + id))
  const body = gh.comments[1]!.body
  assert.ok(body.includes(sha.slice(0, 7)))
  for (const [label, layout] of [
    ['Open application', 'app'],
    ['Open workspace', 'split'],
    ['Terminal', 'terminal'],
  ])
    assert.ok(
      body.includes(
        '[' +
          label +
          '](' +
          origin +
          '/?review=' +
          id +
          '&view=' +
          layout +
          ')',
      ),
      label,
    )
  assert.match(body, /Browser startup untested/)
  assert.match(body, /1 declared service · [0-9.]+ (KiB|bytes)/)
  assert.equal(
    (await gh.request('/reviews/' + id + '.bin', gh.readKey)).status,
    200,
  )
  gh.event.workflow_run.pull_requests = []
  assert.equal((await gh.run()).id, id)
  assert.deepEqual(
    gh.writes.filter((path) => path.includes('/issues/')),
    ['POST /issues/12/comments', 'PATCH /issues/comments/39'],
  )
  gh.event.workflow_run.conclusion = 'failure'
  await gh.run()
  assert.ok(!gh.comments[1]!.body.includes('?review='))
})

test('Reject non-PR runs, forged workflow, mismatched downloads and public release from a private repository', async (t) => {
  const gh = await github(t)
  const run = gh.event.workflow_run
  for (const change of [
    { run_attempt: undefined },
    { run_attempt: 0 },
    { event: 'push' },
    { path: '.github/workflows/other.yml' },
    { head_sha: 'invalid' },
  ]) {
    const original = { ...run }
    Object.assign(run, change)
    await assert.rejects(gh.run)
    Object.assign(run, original)
  }
  await assert.rejects(
    handleRun(
      gh.event,
      { ...gh.config, publishKey: undefined, directory: 'public' },
      async () => {
        throw Error('Network access')
      },
    ),
    /public/,
  )
  gh.artifact.digest = 'sha256:' + 'b'.repeat(64)
  await assert.rejects(gh.run)
  assert.equal(gh.writes.length, 0)
})

test('Stale PRs do not get comments, even after a force-push during upload', async (t) => {
  const gh = await github(t)
  gh.pull.head.sha = 'c'.repeat(40)
  assert.equal((await gh.run()).status, 'stale')
  assert.equal(gh.writes.length, 0)
  gh.pull.head.sha = sha
  gh.race()
  assert.equal((await gh.run()).status, 'stale')
  assert.ok(!gh.writes.some((write) => write.includes('/issues/')))
  assert.ok(gh.writes.some((write) => write.startsWith('DELETE /reviews/')))
})

test('Public static deployment stages exactly two files, then checks the remote bytes before posting a link', async (t) => {
  const gh = await github(t)
  Object.assign(gh.event.repository, { visibility: 'public', private: false })
  const base = 'f'.repeat(64)
  const settings = { ...gh.config, publishKey: undefined, base }
  const stage = await handleRun(
    gh.event,
    { ...settings, directory: gh.directory },
    gh.send,
  )
  assert.equal(stage.status, 'staged')
  assert.equal(stage.attempt, 1)
  assert.deepEqual(readdirSync(gh.directory).sort(), [
    stage.id + '.bin',
    stage.id + '.json',
  ])
  assert.equal(gh.writes.length, 0)
  async function confirm() {
    return handleRun(
      gh.event,
      {
        ...settings,
        confirm: true,
        stagedId: stage.id,
        expectedAttempt: stage.attempt,
      },
      gh.send,
    )
  }
  assert.equal((await confirm()).status, 'ready')
  assert.ok(
    gh.comments[1]!.body.includes(
      '?review=' + stage.id + '&base=' + base + '&view=app',
    ),
  )
  writeFileSync(join(gh.directory, stage.id + '.bin'), 'changed')
  await assert.rejects(confirm)
  assert.equal(gh.writes.length, 1)
})

test('A fork build awaiting approval is not a failed build and cannot replace a current review', async (t) => {
  const gh = await github(t)
  const { id } = await gh.run()
  const original = gh.comments[1]!.body
  const count = gh.writes.length
  const run = gh.event.workflow_run
  run.id++
  gh.pull.head.sha = run.head_sha = 'e'.repeat(40)
  run.conclusion = 'action_required'
  for (const selection of ['recent', String(run.id)])
    assert.deepEqual(await publishBuilds(gh.config, selection, gh.send), [
      { status: 'stale' },
    ])
  assert.equal(gh.comments[1]!.body, original)
  assert.equal(gh.writes.length, count)
  assert.equal(
    (await gh.request('/reviews/' + id + '.json', gh.readKey)).status,
    200,
  )
  Object.assign(gh.event.repository, { visibility: 'public', private: false })
  const { publishKey: _, ...settings } = gh.config
  assert.deepEqual(await selectPublicBuilds(settings, 'recent', gh.send), [])
  Object.assign(gh.event.repository, { visibility: 'private', private: true })
  // Approving the run starts its second attempt.
  run.run_attempt++
  run.conclusion = 'success'
  gh.artifact.name = 'review-2.potty'
  assert.equal(
    (await publishBuilds(gh.config, 'recent', gh.send))[0]!.status,
    'ready',
  )
})

test('Bound the artifact response and decline ambiguous or superseded builds', async (t) => {
  const gh = await github(t)
  const size = gh.artifact.size_in_bytes
  for (const length of [size - 1, size + 1, 0, 64 * 1024 * 1024 + 1]) {
    gh.artifact.size_in_bytes = length
    await assert.rejects(gh.run)
  }
  gh.artifact.size_in_bytes = size
  gh.event.workflow_run.pull_requests.push({ number: 25 })
  assert.equal((await gh.run()).status, 'stale')
  gh.event.workflow_run.pull_requests.pop()
  gh.comments.push({
    id: 40,
    user: { login: 'github-actions[bot]', type: 'Bot' },
    body: '<!-- potty-review:v1 102 -->',
  })
  assert.equal((await gh.run()).status, 'stale')
  assert.equal(gh.writes.length, 0)
})

test('A replacement removes the previous private artifact for that PR', async (t) => {
  const gh = await github(t)
  const old = await gh.run()
  gh.pull.head.sha = gh.event.workflow_run.head_sha = '5'.repeat(40)
  gh.event.workflow_run.id++
  const updated = await gh.run()
  assert.notEqual(updated.id, old.id)
  assert.equal(
    (await gh.request('/reviews/' + old.id + '.json', gh.readKey)).status,
    404,
  )
  assert.equal(
    (await gh.request('/reviews/' + updated.id + '.bin', gh.readKey)).status,
    200,
  )
})

test('Manual and scheduled publication load GitHub run metadata and skip repeated deliveries', async (t) => {
  const gh = await github(t)
  const [manual] = await publishBuilds(gh.config, '87', gh.send)
  assert.equal(manual?.status, 'ready')
  const count = gh.writes.length
  const [polled] = await publishBuilds(gh.config, 'recent', gh.send)
  assert.equal(polled?.status, 'stale')
  assert.equal(gh.writes.length, count)
  await assert.rejects(publishBuilds(gh.config, '../../evil', gh.send))
  await assert.rejects(
    publishBuilds({ ...gh.config, directory: 'site' }, 'recent', gh.send),
  )
})

test('Field notes CI output survives the action pack command, private publication and independent client verification', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'potty-action-build-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const input = await writeNotes(join(root, 'input'), false)
  const file = join(root, 'review.potty')
  const result = execFileSync(
    process.execPath,
    ['packaging/review.mjs', 'pack', input, file],
    { encoding: 'utf8' },
  )
  assert.equal(JSON.parse(result).runtime, 'node')
  const packed = readFileSync(file)
  const gh = await github(t, packed)
  const [delivery] = await publishBuilds(gh.config, '87', gh.send)
  assert.ok(delivery?.url)
  const id = new URL(delivery.url).searchParams.get('review')
  async function get(ext: string) {
    const response = await gh.request('/reviews/' + id + ext, gh.readKey)
    assert.equal(response.status, 200)
    return Buffer.from(await response.arrayBuffer())
  }
  const header = await get('.json')
  assert.equal(digest(header), id)
  const metadata = reviewMetadata(JSON.parse(header.toString('utf8')))
  const binary = await get('.bin')
  assert.equal(metadata.sha, sha)
  assert.equal(digest(binary), metadata.digest)
  assert.ok(binary.equals(packed))
})
test('a failed private deletion preserves the old marker for a retry and never leaves a new green link', async (t) => {
  const gh = await github(t)
  const { id: first } = await gh.run()
  const original = gh.comments[1]!.body
  const run = gh.event.workflow_run
  run.id++
  gh.pull.head.sha = run.head_sha = 'e'.repeat(40)
  const delayed: typeof gh.send = (url, options) =>
    options?.method === 'DELETE'
      ? Promise.resolve(new Response(null, { status: 503 }))
      : gh.send(url, options)
  await assert.rejects(
    publishBuilds(gh.config, 'recent', delayed),
    /88.*cleanup/i,
  )
  assert.equal(gh.comments[1]!.body, original)
  const [delivery] = await publishBuilds(gh.config, 'recent', gh.send)
  assert(delivery?.id)
  assert.notEqual(delivery.id, first)
  assert.equal(
    (await gh.request('/reviews/' + first + '.bin', gh.readKey)).status,
    404,
  )
  assert.match(gh.comments[1]!.body, /eeeeeee/)
  assert.equal(
    (await publishBuilds(gh.config, 'recent', gh.send))[0]!.status,
    'stale',
  )
})

test('retain an explicitly selected previous private comparison until the next replacement', async (t) => {
  const gh = await github(t)
  const first = (await gh.run()).id!
  const run = gh.event.workflow_run
  run.id++
  gh.pull.head.sha = run.head_sha = 'b'.repeat(40)
  const settings = { ...gh.config, base: first }
  const second = await handleRun(gh.event, settings, gh.send)
  assert(
    gh.comments[1]!.body.includes(
      '?review=' + second.id + '&base=' + first + '&view=app',
    ),
  )
  assert.equal(
    (await gh.request('/reviews/' + first + '.json', gh.readKey)).status,
    200,
  )
  assert.equal((await handleRun(gh.event, settings, gh.send)).id, second.id)
  assert.equal(
    (await gh.request('/reviews/' + first + '.bin', gh.readKey)).status,
    200,
  )
  run.id++
  gh.pull.head.sha = run.head_sha = 'c'.repeat(40)
  await gh.run()
  for (const id of [first, second.id])
    assert.equal(
      (await gh.request('/reviews/' + id + '.bin', gh.readKey)).status,
      404,
    )
})

test('only a verified newer PR identity can withdraw an obsolete private link after a corrupt build', async (t) => {
  const gh = await github(t)
  const original = (await gh.run()).id!
  const run = gh.event.workflow_run
  const good = gh.artifact.digest
  gh.artifact.digest = 'sha256:' + '1'.repeat(64)
  await assert.rejects(gh.run)
  assert(gh.comments[1]!.body.includes('?review=' + original))
  run.id++
  gh.pull.head.sha = run.head_sha = 'e'.repeat(40)
  const transient: typeof gh.send = (url, options) =>
    url.startsWith('https://artifact.invalid/')
      ? Promise.reject(Error('synthetic-sensitive-untrusted-diagnostic'))
      : gh.send(url, options)
  const pending = publishBuilds(gh.config, 'recent', transient)
  await assert.rejects(pending, /88.*download/i)
  assert(gh.comments[1]!.body.includes('?review=' + original))
  await assert.rejects(
    publishBuilds(gh.config, 'recent', gh.send),
    /88.*artifact/i,
  )
  const notice = gh.comments[1]!.body
  assert.match(notice, /unavailable for `eeeeeee`/)
  assert.doesNotMatch(notice, /\?review=|sensitive|ticket/)
  assert.equal(
    (await gh.request('/reviews/' + original + '.bin', gh.readKey)).status,
    404,
  )
  gh.artifact.digest = good
  const [fixed] = await publishBuilds(gh.config, 'recent', gh.send)
  assert.equal(fixed?.status, 'ready')
  assert(gh.comments[1]!.body.includes('?review=' + fixed?.id))
})

test('only validated packages and reviewed startup reports may replace a current link', async (t) => {
  const gh = await github(t)
  const { id } = await gh.run()
  gh.artifact.name = 'review-2.potty'
  Object.assign(gh.event.workflow_run, { run_attempt: 2 })
  const settings = {
    ...gh.config,
    probeImage: 'f'.repeat(64),
    probeReport: '{"phase":"failed","error":"private PR output"}',
  }
  await assert.rejects(publishBuilds(settings, '87', gh.send), /87.*probe/i)
  assert.match(gh.comments[1]!.body, /preview unavailable/)
  assert.doesNotMatch(gh.comments[1]!.body, /private PR output|\?review=/)
  assert.equal(
    (await gh.request('/reviews/' + id + '.json', gh.readKey)).status,
    404,
  )
  // An unattended poll cannot downgrade a failed explicit check to untested.
  assert.equal(
    (await publishBuilds(gh.config, 'recent', gh.send))[0]!.status,
    'stale',
  )
  gh.artifact.name = 'review-3.potty'
  Object.assign(gh.event.workflow_run, { run_attempt: 3 })
  assert.equal(
    (await publishBuilds(gh.config, 'recent', gh.send))[0]!.status,
    'ready',
  )
})

test('race during artifact verification cannot withdraw another commit’s link', async (t) => {
  const gh = await github(t)
  const old = await gh.run()
  gh.event.workflow_run.id++
  const racing: typeof gh.send = (url, options) => {
    if (url.startsWith('https://artifact.invalid/')) {
      gh.pull.head.sha = 'c'.repeat(40)
      return Promise.resolve(new Response('wrong digest'))
    }
    return gh.send(url, options)
  }
  await assert.rejects(handleRun(gh.event, gh.config, racing))
  assert(gh.comments[1]!.body.includes('?review=' + old.id))
  assert.equal(
    (await gh.request('/reviews/' + old.id + '.bin', gh.readKey)).status,
    200,
  )
})

test('a newer comment blocks staging a superseded public run even if its PR head still matches', async (t) => {
  const gh = await github(t)
  Object.assign(gh.event.repository, { visibility: 'public', private: false })
  gh.comments.push({
    user: { login: 'github-actions[bot]', type: 'Bot' },
    id: 53,
    body: '<!-- potty-review:v1 102.1 -->',
  })
  const result = await handleRun(
    gh.event,
    { ...gh.config, publishKey: undefined, directory: gh.directory },
    gh.send,
  )
  assert.equal(result.status, 'stale')
  assert.deepEqual(readdirSync(gh.directory), [])
  assert.deepEqual(gh.writes, [])
})
test('a rerun downloads exactly the current attempt file and links to the same attempt', async (t) => {
  const gh = await github(t)
  const run = gh.event.workflow_run
  const responses = [
    [gh.artifact],
    [{ ...gh.artifact, name: 'review-2.potty' }, gh.artifact],
    [],
    [{ ...gh.artifact, name: 'review-2.potty' }],
  ]
  let downloads = 0
  const send: typeof gh.send = (url, options) => {
    if (url.includes('/artifacts?')) {
      assert.equal(new URL(url).search, '?name=review-2.potty')
      const artifacts = responses.shift()!
      return Promise.resolve(
        Response.json({ total_count: artifacts.length, artifacts }),
      )
    }
    if (url.startsWith('https://artifact.invalid/')) downloads++
    return gh.send(url, options)
  }
  Object.assign(run, { run_attempt: 2 })
  for (let i = 0; i < 3; i++)
    await assert.rejects(handleRun(gh.event, gh.config, send), /artifact/)
  assert.equal(gh.writes.length, 0)
  assert.equal(downloads, 0)
  assert.equal((await handleRun(gh.event, gh.config, send)).status, 'ready')
  assert.equal(downloads, 1)
  assert.match(gh.comments[1]!.body, /actions\/runs\/87\/attempts\/2\)/)
  assert.equal(responses.length, 0)
})

test('a publisher can narrow the installed runtime list independently of the untrusted manifest', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'potty-action-python-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const input = await writeNotes(join(root, 'input'), true)
  const gh = await github(t, Buffer.from(packReview(input)))
  await assert.rejects(publishBuilds(gh.config, '87', gh.send), /87.*runtime/)
  for (const runtimes of [
    '',
    'any',
    'node, fastapi',
    'fastapi,node',
    'NODE',
    'node,fastapi,vite',
  ]) {
    await assert.rejects(
      handleRun(gh.event, { ...gh.config, runtimes }, async () => {
        throw Error('Network access')
      }),
      /runtime/,
    )
  }
  assert.equal(gh.writes.length, 0)
  const [delivery] = await publishBuilds(
    { ...gh.config, runtimes: 'node,fastapi' },
    '87',
    gh.send,
  )
  assert.equal(delivery?.status, 'ready')
  assert.match(gh.comments[1]!.body, /Python · 1 declared service/)
})
test('a static selection is repository-scoped, bounded, and never fetches a payload or publishes', async (t) => {
  const gh = await github(t)
  const { publishKey: _, ...settings } = gh.config
  const get: typeof gh.send = (url, options) => {
    assert.equal(options?.method, 'GET')
    assert(url.startsWith('https://api.github.com/repos/example/notes'))
    assert(!url.includes('/artifacts'))
    return gh.send(url, options)
  }
  await assert.rejects(selectPublicBuilds(settings, 'recent', get), /public/)
  Object.assign(gh.event.repository, { visibility: 'public', private: false })
  await assert.rejects(
    selectPublicBuilds(
      { ...settings, publishKey: gh.config.publishKey },
      'recent',
      get,
    ),
  )
  for (const id of [
    '',
    '01',
    '87\\nurl=bad',
    '2.3',
    '87/attempt',
    '-1',
    '9007199254740992',
  ]) {
    await assert.rejects(selectPublicBuilds(settings, id, get))
  }
  assert.deepEqual(await selectPublicBuilds(settings, 'recent', get), ['87'])
  assert.deepEqual(await selectPublicBuilds(settings, '87', get), ['87'])
  gh.comments.push({
    user: { login: 'github-actions[bot]', type: 'Bot' },
    id: 53,
    body: '<!-- potty-review:v1 87.1 -->',
  })
  assert.deepEqual(await selectPublicBuilds(settings, 'recent', get), [])
  // A manual dispatch can recover the same attempt if an operator needs to.
  assert.deepEqual(await selectPublicBuilds(settings, '87', get), ['87'])
  gh.event.workflow_run.run_attempt++
  assert.deepEqual(await selectPublicBuilds(settings, 'recent', get), ['87'])
  gh.event.workflow_run.pull_requests = []
  assert.deepEqual(await selectPublicBuilds(settings, 'recent', get), ['87'])
  gh.pull.state = 'closed'
  assert.deepEqual(await selectPublicBuilds(settings, 'recent', get), [])
  assert.deepEqual(await selectPublicBuilds(settings, '87', get), [])
  assert.deepEqual(gh.writes, [])
})

test('static candidates choose one new run per PR, omit expired or invalid records and cap matrix size', async (t) => {
  const gh = await github(t)
  Object.assign(gh.event.repository, { visibility: 'public', private: false })
  const { publishKey: _, ...settings } = gh.config
  const run = gh.event.workflow_run
  const runs = Array.from({ length: 12 }, (_, i) => ({
    ...run,
    id: 91 + i,
    pull_requests: [{ number: 12 + i }],
  }))
  const batch = [
    { ...run, id: 303, created_at: 'invalid' },
    {
      ...run,
      id: 304,
      created_at: new Date(Date.now() - 3700000).toISOString(),
    },
    { ...run, id: '5' },
    { ...run, id: 321, path: 'untrusted.yml' },
    { ...run, id: 322, pull_requests: [{ number: 0 }] },
    { ...run, id: 323, head_sha: 'c'.repeat(40) },
    { ...run, id: 201 },
    ...runs,
  ]
  const send: typeof gh.send = (url, options) => {
    const path = new URL(url).pathname
    if (path.endsWith('review-build.yml/runs'))
      return Promise.resolve(Response.json({ workflow_runs: batch }))
    const pr = path.match(/\/pulls\/(\d+)$/)?.[1]
    if (pr)
      return Promise.resolve(Response.json({ ...gh.pull, number: Number(pr) }))
    if (path.endsWith('/comments')) return Promise.resolve(Response.json([]))
    return gh.send(url, options)
  }
  assert.deepEqual(await selectPublicBuilds(settings, 'recent', send), [
    '201',
    '102',
    '101',
    '100',
    '99',
  ])
  batch.splice(0, 7)
  assert.deepEqual(await selectPublicBuilds(settings, 'recent', send), [
    '102',
    '101',
    '100',
    '99',
    '98',
  ])
  assert.deepEqual(gh.writes, [])
})

test('public confirmation requires anonymous binary delivery with safe response headers', async (t) => {
  const gh = await github(t)
  Object.assign(gh.event.repository, { visibility: 'public', private: false })
  const { publishKey: _, ...settings } = gh.config
  const stage = await handleRun(
    gh.event,
    { ...settings, directory: gh.directory },
    gh.send,
  )
  assert.equal(stage.status, 'staged')
  const approval = {
    ...settings,
    confirm: true,
    stagedId: stage.id,
    expectedAttempt: stage.attempt,
  }
  for (const field of [
    'set-cookie',
    'x-content-type-options',
    'content-type',
    'cache-control',
  ]) {
    const bad: typeof gh.send = async (url, options) => {
      const reply = await gh.send(url, options)
      if (url.startsWith(origin + '/reviews/')) {
        assert.equal(options?.credentials, 'omit')
        assert.equal(options.cache, 'no-store')
        if (field === 'set-cookie') reply.headers.set(field, 'session=wrong')
        else reply.headers.delete(field)
      }
      return reply
    }
    await assert.rejects(handleRun(gh.event, approval, bad), /storage/)
    assert.equal(gh.writes.length, 0)
  }
  assert.equal((await handleRun(gh.event, approval, gh.send)).status, 'ready')
})

test('a same-head rerun during upload retracts only the unannounced pair and never replaces an existing link', async (t) => {
  for (const phase of ['in_progress', 'failure', 'success']) {
    const gh = await github(t)
    const published = await gh.run()
    const old = gh.comments[1]!.body
    const run = gh.event.workflow_run
    run.id++
    run.created_at = new Date(Date.parse(run.created_at) + 500).toISOString()
    const before = gh.writes.length
    const send: typeof gh.send = async (url, opts) => {
      const response = await gh.send(url, opts)
      if (opts?.method === 'PUT') {
        if (phase === 'in_progress') run.status = phase
        else {
          run.run_attempt++
          run.conclusion = phase
        }
      }
      return response
    }
    const [result] = await publishBuilds(gh.config, String(run.id), send)
    assert.equal(result?.status, 'stale')
    assert.equal(gh.comments[1]!.body, old)
    const path = gh.writes[before]!.slice(4)
    assert.notEqual(path, '/reviews/' + published.id)
    assert.deepEqual(gh.writes.slice(before), ['PUT ' + path, 'DELETE ' + path])
    assert.equal((await gh.request(path + '.json', gh.readKey)).status, 404)
    assert.equal(
      (await gh.request('/reviews/' + published.id + '.bin', gh.readKey))
        .status,
      200,
    )
  }
})

test('stale private cleanup cannot revoke an identical existing, retained or newly announced pair', async (t) => {
  for (const prior of ['existing', 'retained', 'newer']) {
    const gh = await github(t)
    const { id } = await gh.run()
    const run = gh.event.workflow_run
    run.run_attempt++
    gh.artifact.name = 'review-2.potty'
    const marker = gh.comments[1]!
    if (prior === 'retained')
      marker.body =
        '<!-- potty-review:v1 87.1 ' + 'c'.repeat(64) + ' ' + id + ' -->'
    if (prior === 'newer') marker.body = '<!-- potty-review:v1 87.1 -->'
    const send: typeof gh.send = async (url, opts) => {
      const response = await gh.send(url, opts)
      if (opts?.method === 'PUT') {
        run.run_attempt++
        if (prior === 'newer')
          marker.body = '<!-- potty-review:v1 87.3 ' + id + ' -->'
      }
      return response
    }
    const [result] = await publishBuilds(gh.config, '87', send)
    assert.equal(result?.status, 'stale')
    assert.equal(
      (await gh.request('/reviews/' + id + '.bin', gh.readKey)).status,
      200,
    )
    assert.ok(!gh.writes.some((write) => write.startsWith('DELETE')))
  }
})

test('completed attempt is rechecked before a failed run or a failed startup probe can revoke a review', async (t) => {
  for (const phase of ['build', 'probe']) {
    const gh = await github(t)
    const old = (await gh.run()).id
    const original = gh.comments[1]!.body
    const run = gh.event.workflow_run
    run.id++
    if (phase === 'build') run.conclusion = 'failure'
    const send: typeof gh.send = async (url, opts) => {
      const response = await gh.send(url, opts)
      if (url.includes('/comments?')) {
        run.run_attempt++
        run.conclusion = 'success'
      }
      return response
    }
    const settings =
      phase === 'probe'
        ? { ...gh.config, probeReport: '{}', probeImage: 'f'.repeat(64) }
        : gh.config
    const result = publishBuilds(settings, String(run.id), send)
    if (phase === 'probe') await assert.rejects(result, /probe/)
    else assert.equal((await result)[0]!.status, 'stale')
    assert.equal(gh.comments[1]!.body, original)
    assert.equal(
      (await gh.request('/reviews/' + old + '.json', gh.readKey)).status,
      200,
    )
  }
})

test('an explicit failed probe blocks automatic publication even without an earlier successful preview', async (t) => {
  for (const prior of [
    '',
    '<!-- potty-review:v1 86.1 -->',
    '<!-- potty-review:v1 87.1 retry -->',
  ]) {
    const gh = await github(t)
    if (prior)
      gh.comments.push({
        user: { login: 'github-actions[bot]', type: 'Bot' },
        id: 39,
        body: prior,
      })
    await assert.rejects(
      publishBuilds(
        {
          ...gh.config,
          probeReport: '{"phase":"failed","error":"private PR output"}',
          probeImage: 'b'.repeat(64),
        },
        '87',
        gh.send,
      ),
      /87.*probe/,
    )
    assert.match(gh.comments[1]!.body, /^<!-- potty-review:v1 87\.1 -->/)
    assert.doesNotMatch(gh.comments[1]!.body, /private PR output|\?review=/)
    assert.equal(
      (await publishBuilds(gh.config, 'recent', gh.send))[0]!.status,
      'stale',
    )
    assert.ok(gh.writes.every((write) => write.includes('/issues/')))
    assert.equal(
      (await publishBuilds(gh.config, '87', gh.send))[0]!.status,
      'ready',
    )
  }
})

test('public approval pins its attempt before staging, including a rerun in progress during download', async (t) => {
  for (const phase of ['before', 'during']) {
    const gh = await github(t)
    Object.assign(gh.event.repository, { visibility: 'public', private: false })
    const settings = {
      ...gh.config,
      publishKey: undefined,
      directory: gh.directory,
      expectedAttempt: 1,
    }
    const run = gh.event.workflow_run
    if (phase === 'before') {
      run.run_attempt++
      gh.artifact.name = 'review-2.potty'
    }
    const send: typeof gh.send = async (url, opts) => {
      if (phase === 'before') assert(!url.includes('/artifacts'))
      const response = await gh.send(url, opts)
      if (url.startsWith('https://artifact.invalid/')) run.run_attempt++
      return response
    }
    const [stage] = await publishBuilds(settings, '87', send)
    assert.equal(stage?.status, 'stale')
    assert.equal(gh.writes.length, 0)
    assert.deepEqual(readdirSync(gh.directory), [])
  }
})

test('public confirmation must match the exact staged pair and attempt, including failed builds and mid-read reruns', async (t) => {
  const gh = await github(t)
  Object.assign(gh.event.repository, { visibility: 'public', private: false })
  const settings = { ...gh.config, publishKey: undefined }
  const run = gh.event.workflow_run
  const stage = async () =>
    (
      await publishBuilds(
        { ...settings, directory: gh.directory },
        '87',
        gh.send,
      )
    )[0]!
  const first = await stage()
  assert.equal(first.status, 'staged')
  assert.equal(first.attempt, 1)
  const approved = {
    ...settings,
    confirm: true,
    expectedAttempt: first.attempt,
    stagedId: first.id,
  }
  const noReads: typeof gh.send = (url, opts) => {
    assert.notEqual(new URL(url).origin, origin)
    return gh.send(url, opts)
  }
  for (const change of [
    { expectedAttempt: undefined },
    { expectedAttempt: 0 },
    { stagedId: undefined },
    { stagedId: 'invalid' },
  ]) {
    await assert.rejects(
      publishBuilds({ ...approved, ...change }, '87', noReads),
      /identity/,
    )
  }
  assert.equal(
    (
      await publishBuilds(
        { ...approved, stagedId: 'e'.repeat(64) },
        '87',
        noReads,
      )
    )[0]!.status,
    'stale',
  )
  const rerun: typeof gh.send = async (url, opts) => {
    const response = await gh.send(url, opts)
    if (url.endsWith('.bin')) run.run_attempt++
    return response
  }
  assert.equal((await publishBuilds(approved, '87', rerun))[0]!.status, 'stale')
  gh.artifact.name = 'review-2.potty'
  // Identical bytes can retain the same public ID across attempts.
  assert.equal((await stage()).id, first.id)
  assert.equal(
    (await publishBuilds(approved, '87', noReads))[0]!.status,
    'stale',
  )
  run.conclusion = 'failure'
  const failed = await stage()
  assert.equal(failed.status, 'failed')
  assert.equal(failed.attempt, 2)
  run.run_attempt++
  run.conclusion = 'success'
  gh.artifact.name = 'review-3.potty'
  assert.equal(
    (
      await publishBuilds(
        { ...approved, expectedAttempt: failed.attempt, stagedId: undefined },
        '87',
        noReads,
      )
    )[0]!.status,
    'stale',
  )
  assert.deepEqual(gh.writes, [])
})
