// Preloaded only by review-ci-external.test.ts in the trusted job. Never
// delegate to a real HTTP client, including on an unexpected request.
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const store = process.env.FIXTURE_STORE!
const base = 'https://api.github.com/repos/example/workshop'
const selecting = process.env.FIXTURE_PUBLIC === '1'
const staged = process.env.FIXTURE_STATIC
const repo = {
  id: 1,
  full_name: 'example/workshop',
  private: !selecting && !staged,
  visibility: selecting || staged ? 'public' : 'private',
}
const sha = 'c'.repeat(40)
const created = Number(process.env.FIXTURE_CREATED)
const artifact = readFileSync(join(store, 'review-1.potty'))
const digest = hash('sha256', artifact)
const ticket = 'https://objects.invalid/synthetic-ticket'
let published = false
let checked = 0
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init)
  const auth = req.headers.get('authorization')
  if (selecting) {
    assert.equal(req.method, 'GET')
    assert.ok(req.url.startsWith(base) && !req.url.includes('/artifacts'))
  }
  if (req.url === ticket) {
    assert.equal(req.redirect, 'error')
    assert.equal(auth, null)
    return new Response(artifact)
  }
  if (req.url.startsWith('https://reviews.test/reviews/')) {
    if (staged) {
      assert.equal(auth, null)
      assert.equal(req.method, 'GET')
      assert.equal(req.credentials, 'omit')
      const file = new URL(req.url).pathname.slice('/reviews/'.length)
      assert.match(file, /^[a-f0-9]{64}\.(bin|json)$/)
      if (file.endsWith('.bin')) published = true
      return new Response(readFileSync(join(staged, file)), {
        headers: {
          'content-type': file.endsWith('.json')
            ? 'application/json'
            : 'application/octet-stream',
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
        },
      })
    }
    assert.equal(req.method, 'PUT')
    assert.equal(req.redirect, 'error')
    assert.equal(auth, 'Bearer ' + 'e'.repeat(64))
    assert.equal(req.headers.get('x-potty-pr'), '25')
    assert.equal(req.headers.get('x-potty-sha'), sha)
    assert.equal(
      req.headers.get('x-potty-expires'),
      String(created + 6 * 3600_000),
    )
    assert.equal(req.headers.get('content-type'), 'application/octet-stream')
    assert.ok(artifact.equals(new Uint8Array(await req.arrayBuffer())))
    const metadata = JSON.stringify({
      version: 1,
      repository: repo.full_name,
      pr: 25,
      sha,
      digest,
      bytes: artifact.length,
      expiresAt: created + 6 * 3600_000,
      visibility: 'private',
    })
    assert.equal(
      req.url,
      'https://reviews.test/reviews/' + hash('sha256', metadata),
    )
    writeFileSync(join(store, 'receipt.json'), metadata)
    published = true
    return new Response(null, { status: 201 })
  }
  assert.ok(req.url.startsWith(base))
  assert.equal(req.redirect, 'manual')
  assert.equal(auth, 'Bearer synthetic-github')
  const pull = {
    number: 25,
    state: 'open',
    head: { sha, repo: { id: 7 }, ref: 'change' },
    base: { repo: { id: 1 } },
  }
  const route = req.url.slice(base.length)
  if (req.method === 'POST' && route === '/issues/25/comments') {
    assert.ok(published && checked === 3)
    const { body } = await req.json()
    if (!staged) writeFileSync(join(store, 'comment'), body)
    return Response.json({ id: 125 })
  }
  assert.equal(req.method, 'GET')
  if (!route) return Response.json(repo)
  const run = {
    id: 78,
    run_attempt: 1,
    event: 'pull_request',
    status: 'completed',
    conclusion: 'success',
    path: '.github/workflows/review-build.yml',
    repository: repo,
    head_repository: { id: 7 },
    head_sha: sha,
    head_branch: 'change',
    created_at: new Date(created).toISOString(),
    // Some fork runs have no attached PR array.
  }
  if (route === '/actions/runs/78') return Response.json(run)
  if (
    selecting &&
    route ===
      '/actions/workflows/review-build.yml/runs?event=pull_request&status=completed&per_page=20'
  )
    return Response.json({ workflow_runs: [run] })
  if (route === '/commits/' + sha + '/pulls?per_page=100')
    return Response.json(
      process.env.FIXTURE_FULL_PAGE
        ? [pull, ...Array(99).fill({ ...pull, state: 'closed' })]
        : [pull],
    )
  if (route === '/pulls/25') {
    checked++
    return Response.json(pull)
  }
  if (route === '/issues/25/comments?per_page=100&page=1')
    return Response.json([])
  if (route === '/actions/runs/78/artifacts?name=review-1.potty')
    return Response.json({
      total_count: 1,
      artifacts: [
        {
          id: 113,
          name: 'review-1.potty',
          digest: 'sha256:' + digest,
          size_in_bytes: artifact.length,
          expired: false,
        },
      ],
    })
  if (route === '/actions/artifacts/113/zip') return Response.redirect(ticket)
  throw Error('Unexpected synthetic request')
}
