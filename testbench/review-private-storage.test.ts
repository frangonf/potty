import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { connect } from 'node:net'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { encodeReview } from '../packages/protocol/src/review.ts'
import { reviewServer } from '../services/reviews/server.ts'
import * as store from '../services/reviews/store.ts'

const repository = 'demo/workshop'
const readKey = '1'.repeat(64)
const publishKey = '2'.repeat(64)
const bytes = encodeReview(
  { argv: ['/bin/sh', 'api'], port: 3000, backend: ['/api'] },
  [
    { path: 'dist/index.html', bytes: Buffer.from('synthetic') },
    { path: 'server/api', bytes: Buffer.from('exit 1') },
  ],
)

function fixture(t: TestContext) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'potty-private-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const directory = join(root, 'reviews')
  const revision = {
    repository,
    sha: 'a'.repeat(40),
    pr: 1,
    visibility: 'private' as const,
    expiresAt: Date.now() + 120000,
  }
  const { id } = store.publishReview(directory, bytes, revision)
  const bin = join(directory, id + '.bin')
  const json = join(directory, id + '.json')
  return { root, directory, revision, id, bin, json }
}

async function client(t: TestContext, directory: string) {
  const server = reviewServer({
    directory,
    repository,
    readKey,
    publishKey,
    origin: 'https://review.invalid',
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return async (
    id: string,
    method = 'DELETE',
    pr = 1,
    key = method === 'DELETE' ? publishKey : readKey,
  ) => {
    const response = await fetch(
      'http://127.0.0.1:' + address.port + '/reviews/' + id,
      {
        method,
        headers: { authorization: 'Bearer ' + key, 'x-potty-pr': String(pr) },
      },
    )
    if (!response.ok) assert.equal(await response.text(), '')
    return response.status
  }
}

test('authorized deletion reports storage faults, preserves retry identity and hides unrelated IDs', async (t) => {
  const { directory, id, bin, json, revision } = fixture(t)
  const request = await client(t, directory)
  for (const other of [
    { repository: 'other/app' },
    { visibility: 'public' as const },
  ]) {
    const item = store.publishReview(directory, bytes, {
      ...revision,
      ...other,
    })
    assert.equal(await request(item.id), 404)
    assert.ok(existsSync(join(directory, item.id + '.bin')))
  }
  assert.equal(await request(id, 'DELETE', 2), 404)
  assert.equal(await request(id, 'DELETE', 1, readKey), 403)
  const metadata = readFileSync(json)
  renameSync(bin, bin + '.safe')
  mkdirSync(bin)
  assert.equal(await request(id), 503)
  assert.deepEqual(readFileSync(json), metadata)
  assert.equal(await request(id + '.json', 'GET'), 404)
  assert.equal(await request(id + '.bin', 'GET'), 404)
  rmdirSync(bin)
  renameSync(bin + '.safe', bin)
  assert.equal(await request(id), 204)
  assert.equal(await request(id), 404)
  assert.deepEqual([existsSync(json), existsSync(bin)], [false, false])
  renameSync(directory, directory + '.offline')
  assert.equal(await request(id), 503)
  assert.equal(await request(id + '.bin', 'GET'), 404)
})

test('interrupted deletion leaves a retryable receipt with no reads, including gateway metadata', async (t) => {
  const { root, directory, bin, json, id } = fixture(t)
  // Node permissions allow only binary deletion. Simulate a real denied
  // metadata unlink even when the runner can bypass POSIX mode bits.
  execFileSync(
    process.execPath,
    [
      '--permission',
      '--allow-fs-read=' + process.cwd(),
      '--allow-fs-read=' + root,
      '--allow-fs-write=' + bin,
      '--input-type=module',
      '-e',
      `import { removeReview } from './services/reviews/store.ts'
     import assert from 'node:assert/strict'
     assert.throws(() => removeReview(process.argv[1], process.argv[2], 'demo/workshop', 1), { code: 'ERR_ACCESS_DENIED' })`,
      directory,
      id,
    ],
    { env: { HOME: root, TMPDIR: root }, timeout: 5000 },
  )
  assert.ok(!existsSync(bin))
  assert.ok(existsSync(json))
  assert.throws(() =>
    store.readPrivate(directory, repository, id, 'json', Date.now()),
  )
  const request = await client(t, directory)
  assert.equal(await request(id), 204)
  assert.ok(!existsSync(json))
})

test('metadata never authorizes missing, redirected, multiply linked or truncated private bytes', (t) => {
  const { root, directory, id, bin } = fixture(t)
  const other = join(root, 'other')
  renameSync(bin, other)
  const read = () =>
    store.readPrivate(directory, repository, id, 'json', Date.now())
  assert.throws(read)
  symlinkSync(other, bin)
  assert.throws(read)
  unlinkSync(bin)
  linkSync(other, bin)
  assert.throws(read)
  unlinkSync(bin)
  writeFileSync(bin, bytes.subarray(1))
  assert.throws(read)
  writeFileSync(bin, bytes)
  assert.doesNotThrow(read)
})

test('failed metadata installation rolls back only its own new binary', (t) => {
  const { directory, revision, bin, json } = fixture(t)
  unlinkSync(json)
  mkdirSync(json)
  const install = () => store.publishReview(directory, bytes, revision)
  assert.throws(install)
  assert.ok(existsSync(bin))
  unlinkSync(bin)
  assert.throws(install)
  assert.deepEqual(readdirSync(directory), [basename(json)])
  rmdirSync(json)
  assert.doesNotThrow(install)
})

test('private expiry continues past damaged entries and retries only authorized pairs', async (t) => {
  const { directory, bin, json, revision } = fixture(t)
  const now = revision.expiresAt
  const keep = [
    { ...revision, repository: 'other/app' },
    { ...revision, visibility: 'public' as const },
    { ...revision, expiresAt: now + 60000 },
  ].map((item) => store.publishReview(directory, bytes, item).id)
  const valid = store.publishReview(directory, bytes, { ...revision, pr: 2 })
  writeFileSync(bin, Buffer.alloc(bytes.length, 7))
  const sweep = () => store.sweepPrivate(directory, repository, now)
  assert.deepEqual(await sweep(), { removed: 1, errors: 1 })
  assert.ok(!existsSync(join(directory, valid.id + '.json')))
  assert.ok(existsSync(json))
  assert.equal(readFileSync(bin)[0], 7)
  for (const id of keep) assert.ok(existsSync(join(directory, id + '.bin')))
  writeFileSync(bin, bytes)
  assert.deepEqual(await sweep(), { removed: 1, errors: 0 })
  renameSync(directory, directory + '.unmounted')
  assert.deepEqual(await sweep(), { removed: 0, errors: 1 })
})

test('private expiry releases the event loop between removals, handles several batches and preserves unknown data', async (t) => {
  const { directory, revision } = fixture(t)
  for (let pr = 2; pr <= 48; pr++)
    store.publishReview(directory, bytes, { ...revision, pr })
  writeFileSync(join(directory, 'operator-note'), 'preserve')
  let observed = false
  const sweeping = store.sweepPrivate(directory, repository, revision.expiresAt)
  const tick = () => {
    const remaining = readdirSync(directory).length
    if (remaining > 1 && remaining < 97) observed = true
    if (remaining > 1 && !observed) job = setImmediate(tick)
  }
  let job = setImmediate(tick)
  try {
    assert.deepEqual(await sweeping, { removed: 48, errors: 0 })
    assert.ok(observed)
    assert.deepEqual(readdirSync(directory), ['operator-note'])
  } finally {
    clearImmediate(job)
  }
})

test('operator inspection reports bounded anomalies without reading unknown names or mutating the store', (t) => {
  const { root, directory, bin, id, revision } = fixture(t)
  const missing = store.publishReview(directory, bytes, {
    ...revision,
    pr: 2,
  }).id
  unlinkSync(join(directory, missing + '.bin'))
  const detached = 'b'.repeat(64)
  writeFileSync(join(directory, detached + '.bin'), 'detached')
  const temp = bin + '.' + randomUUID()
  writeFileSync(temp, 'unfinished')
  const foreign = store.publishReview(directory, bytes, {
    ...revision,
    repository: 'other/app',
  })
  writeFileSync(join(directory, 'private-name'), 'private-value')
  symlinkSync(
    join(directory, 'private-name'),
    join(directory, 'c'.repeat(64) + '.json'),
  )
  const before = readdirSync(directory)
  const report = execFileSync(
    process.execPath,
    [
      '--permission',
      '--allow-fs-read=' + process.cwd(),
      '--allow-fs-read=' + root,
      'services/reviews/store.ts',
      'inspect',
      directory,
      repository,
    ],
    { env: { HOME: root, TMPDIR: root }, encoding: 'utf8', timeout: 5000 },
  )
  assert.deepEqual(readdirSync(directory), before)
  for (const hidden of [
    root,
    'private-name',
    'private-value',
    foreign.id,
    'unfinished',
    'other/app',
  ])
    assert.ok(!report.includes(hidden))
  const summary = JSON.parse(report)
  assert.equal(summary.truncated, false)
  assert.equal(summary.orphanBinaries, 1)
  assert.equal(summary.missingBinaries, 1)
  assert.equal(summary.temporary, 1)
  assert.equal(summary.invalid, 1)
  for (const name of [id, missing, detached]) assert.ok(report.includes(name))
  for (let i = 0; i < 50; i++) writeFileSync(bin + '.' + randomUUID(), '')
  assert.ok(store.inspectPrivate(directory, repository).samples.length <= 32)
  assert.equal(store.inspectPrivate(directory, repository, 1).truncated, true)
  for (const n of [0, -1, 8193, NaN])
    assert.throws(() => store.inspectPrivate(directory, repository, n))
  const alias = join(root, 'alias')
  symlinkSync(directory, alias)
  assert.throws(() => store.inspectPrivate(alias, repository))
})

test('stalled downloads leave metadata readable and lose their slots at the deadline', async (t) => {
  const { directory, revision } = fixture(t)
  // Exceed the loopback socket buffers, so the responses cannot finish.
  const large = encodeReview(
    { argv: ['/bin/sh', 'api'], port: 3000, backend: ['/api'] },
    [
      { path: 'dist/index.html', bytes: Buffer.alloc(32 * 1024 * 1024) },
      { path: 'server/api', bytes: Buffer.from('exit 1') },
    ],
  )
  const { id } = store.publishReview(directory, large, revision)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const server = reviewServer({
    directory,
    repository,
    readKey,
    publishKey,
    origin: 'https://review.invalid',
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.close()
    server.closeAllConnections()
  })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const { port } = address
  const closed: Promise<unknown>[] = []
  for (let i = 0; i < 2; i++) {
    const started = once(server, 'request')
    const socket = connect(port, '127.0.0.1')
    socket.on('error', () => {})
    t.after(() => socket.destroy())
    socket.write(
      `GET /reviews/${id}.bin HTTP/1.1\r\nHost: review.invalid\r\nAuthorization: Bearer ${readKey}\r\n\r\n`,
    )
    const [, response] = await started
    closed.push(once(response, 'close'))
  }
  const get = (format: string) =>
    fetch(`http://127.0.0.1:${port}/reviews/${id}.${format}`, {
      headers: { authorization: 'Bearer ' + readKey },
    })
  const busy = await get('bin')
  assert.equal(busy.status, 503)
  assert.equal(busy.headers.get('retry-after'), '5')
  const metadata = await get('json')
  assert.equal(metadata.status, 200)
  assert.equal((await metadata.json()).bytes, large.length)
  t.mock.timers.tick(90000)
  await Promise.all(closed)
  const ready = await get('bin')
  assert.equal(ready.status, 200)
  assert.equal((await ready.arrayBuffer()).byteLength, large.length)
})
