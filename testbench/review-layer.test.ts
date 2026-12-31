import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { buildReviewLayer } from '../packaging/review-layer.mjs'
import { encodeReview } from '../packages/protocol/src/review.ts'
import { tryPublicLayer } from '../packages/session/src/review-layer.ts'
import { prepareReview } from '../services/reviews/store.ts'

const settings = {
  argv: ['/usr/local/bin/node', 'app.mjs'],
  port: 3000,
  backend: ['/api'],
}
const file = (path: string, size: number, fill: number) => ({
  path,
  bytes: Buffer.alloc(size, fill),
})
function fixture(
  pr = 1,
  repository = 'team/notes',
  files = [
    file('dist/base.css', 4096, 7),
    file('dist/index.html', pr * 20, pr),
    file('dist/vendor.js', 12000, 8),
    file('server/app.mjs', 100, pr),
    file('server/seed.db', 8192, 9),
  ],
) {
  const bytes = encodeReview(settings, files)
  const { id, metadata } = prepareReview(bytes, {
    repository,
    pr,
    sha: pr.toString(16).padStart(40, '0'),
    expiresAt: Date.now() + 60000,
    visibility: 'public',
  })
  return { id, metadata, bytes, layer: buildReviewLayer(id, metadata, bytes)! }
}
type Example = ReturnType<typeof fixture>
class Lab {
  origin = 'https://owner.invalid'
  current = fixture()
  opens = 0
  writes = 0
  denied = false
  quota = false
  noRange = false
  partial: (data: Uint8Array<ArrayBuffer>, range: string) => Response = (
    data,
    range,
  ) => new Response(data, { status: 206, headers: { 'Content-Range': range } })
  changes: (bytes: Uint8Array) => void = () => {}
  total = 0
  requests: string[] = []
  ranges: string[] = []
  entries = new Map<string, Response>()
  sidecar: () => Response = () => new Response(this.current.layer)
  cache = {
    match: async (key: string) => this.entries.get(key)?.clone(),
    put: async (key: string, body: Response) => {
      if (this.quota) throw Error('quota')
      this.writes++
      this.entries.set(key, body)
    },
    keys: async () =>
      Array.from(this.entries.keys(), (key) => new Request(key)),
    delete: async (key: Request | string) =>
      this.entries.delete(typeof key === 'string' ? key : key.url),
  }
  constructor(t: TestContext) {
    for (const [name, value] of [
      ['location', new URL(this.origin)],
      [
        'caches',
        {
          open: async (name: string) => {
            this.opens++
            assert.equal(name, 'potty-review-public-v1')
            if (this.denied) throw Error('unavailable')
            return this.cache
          },
        },
      ],
    ] as const) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, name)
      Object.defineProperty(globalThis, name, { value, configurable: true })
      t.after(() => {
        if (previous) Object.defineProperty(globalThis, name, previous)
        else Reflect.deleteProperty(globalThis, name)
      })
    }
    t.mock.method(
      globalThis,
      'fetch',
      async (path: string, init: RequestInit) => {
        this.requests.push(path)
        assert.equal(init.mode, 'same-origin')
        assert.equal(init.credentials, 'omit')
        assert.equal(init.redirect, 'error')
        assert.equal(init.cache, 'no-store')
        assert.ok(init.signal)
        const root = '/reviews/' + this.current.id
        if (path === root + '.layers') return this.sidecar()
        assert.equal(path, root + '.bin')
        const data = this.current.bytes.slice()
        this.changes(data)
        const range = new Headers(init.headers).get('range')
        if (range && !this.noRange) {
          this.ranges.push(range)
          const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(range)!
          assert(Number(start) <= Number(end) && Number(end) < data.length)
          this.total += Number(end) - Number(start) + 1
          return this.partial(
            data.subarray(Number(start), Number(end) + 1),
            'bytes ' + start + '-' + end + '/' + data.length,
          )
        }
        this.total += data.length
        return new Response(data)
      },
    )
  }
  load(item: Example = this.current, signal?: AbortSignal) {
    this.current = item
    this.ranges = []
    this.total = 0
    return tryPublicLayer(item.id, item.metadata, signal)
  }
}

test('Publisher binds a compact public index to validated metadata, byte length, digest and canonical file boundaries', () => {
  const { id, metadata, bytes, layer } = fixture()
  assert.equal(layer.length, 40 * 4)
  assert.equal(layer.includes(Buffer.from('vendor.js')), false)
  assert.deepEqual(buildReviewLayer(id, metadata, bytes), layer)
  assert.equal(
    buildReviewLayer(id, { ...metadata, visibility: 'private' }, bytes),
    undefined,
  )
  assert.throws(() => buildReviewLayer(id, { ...metadata, pr: 7 }, bytes))
  assert.throws(() =>
    buildReviewLayer(id, { ...metadata, expiresAt: 1 }, bytes),
  )
  assert.throws(() => buildReviewLayer(id, metadata, bytes.subarray(1)))
  assert.throws(() =>
    buildReviewLayer(id, metadata, new Uint8Array(bytes.length)),
  )
  assert.equal(
    fixture(1, 'team/tiny', [
      file('dist/index.html', 4095, 3),
      file('server/empty', 0, 1),
    ]).layer,
    undefined,
  )
  const big = fixture(1, 'team/large', [
    file('dist/index.html', 1024 * 1024 + 4096, 4),
    file('server/empty', 0, 1),
  ])
  assert.equal(big.layer.length, 40 * 3)
  assert.equal(big.layer.readUInt32BE(44), 1024 * 1024)
  const many = fixture(1, 'team/many', [
    file('dist/index.html', 1, 5),
    ...Array.from({ length: 300 }, (_, i) =>
      file('server/' + String(i).padStart(3, '0'), 4096, i),
    ),
    file('server/zzz', 8192, 6),
  ])
  assert.equal(many.layer.length, 40 * 257)
  assert.equal(many.layer.readUInt32BE(40 * 256 + 4), 8192)
})

test('Reuse stable files after an earlier file changes size, but never across repositories', async (t) => {
  const lab = new Lab(t)
  const a = lab.current,
    b = fixture(2)
  assert.deepEqual(await lab.load(), a.bytes)
  assert.equal(lab.total, a.bytes.length)
  assert.equal(lab.entries.size, 3)
  assert.equal(lab.requests.length, 2)
  assert.deepEqual(await lab.load(b), b.bytes)
  assert.equal(lab.total, b.bytes.length - 4096 - 12000 - 8192)
  assert.equal(lab.ranges.length, 3)
  assert.equal(lab.writes, 3)
  for (const key of lab.entries.keys()) {
    assert.equal(new URL(key).origin, lab.origin)
    assert(!key.includes('notes') && !key.includes(a.id) && !key.includes(b.id))
  }
  const other = fixture(3, 'another/repo')
  assert.deepEqual(await lab.load(other), other.bytes)
  assert.equal(lab.total, other.bytes.length)
  assert.equal(lab.entries.size, 6)
})

test('Private, mismatched and expired metadata never open a cache or fetch an index', async (t) => {
  const lab = new Lab(t)
  const { id, metadata } = lab.current
  assert.equal(
    await tryPublicLayer(id, { ...metadata, visibility: 'private' }),
    undefined,
  )
  assert.equal(await tryPublicLayer('https://bad.invalid', metadata), undefined)
  assert.equal(
    await tryPublicLayer(id, { ...metadata, sha: 'a'.repeat(40) }),
    undefined,
  )
  await assert.rejects(
    tryPublicLayer(id, { ...metadata, expiresAt: 1 }),
    /expired/,
  )
  await assert.rejects(tryPublicLayer(id, metadata, AbortSignal.abort()))
  assert.equal(lab.opens, 0)
  assert.equal(lab.requests.length, 0)
})

test('Ignore malformed hints, oversized responses, stale revisions and unverified bytes before any write', async (t) => {
  const lab = new Lab(t)
  const { layer } = lab.current
  for (const reply of [
    new Response(null, { status: 404 }),
    new Response(fixture(2).layer),
    new Response(new Uint8Array(10281)),
    new Response(layer.subarray(0, 39)),
  ]) {
    lab.sidecar = () => reply
    assert.equal(await lab.load(), undefined)
  }
  for (const [offset, value] of [
    [40, 0xffffffff],
    [44, 0],
    [80, layer.readUInt32BE(40)],
  ] as const) {
    const altered = Buffer.from(layer)
    altered.writeUInt32BE(value, offset)
    lab.sidecar = () => new Response(altered)
    assert.equal(await lab.load(), undefined)
  }
  assert(lab.requests.every((path) => path.endsWith('.layers')))
  const bad = Buffer.from(layer)
  bad.fill(0, 48, 80)
  lab.sidecar = () => new Response(bad)
  assert.equal(await lab.load(), undefined)
  lab.sidecar = () => new Response(layer)
  // Corrupt a byte outside the indexed files. Per-block hashes still match.
  lab.changes = (bytes) => {
    bytes[1] = 0
  }
  assert.equal(await lab.load(), undefined)
  assert.equal(lab.writes, 0)
})

test('Even a valid byte hash cannot turn metadata or a partial file into a cacheable block', async (t) => {
  const lab = new Lab(t)
  const layer = Buffer.from(lab.current.layer)
  layer.writeUInt32BE(0, 40)
  layer.write(hash('sha256', lab.current.bytes.subarray(0, 4096)), 48, 'hex')
  lab.sidecar = () => new Response(layer)
  assert.equal(await lab.load(), undefined)
  assert.equal(lab.writes, 0)
})

test('Reject a wrong or missing Content-Range, truncated bodies and surplus bytes', async (t) => {
  const lab = new Lab(t)
  await lab.load()
  const partial = lab.partial
  for (const broken of [
    () => new Response(null, { status: 416 }),
    (bytes: Uint8Array<ArrayBuffer>) => new Response(bytes, { status: 206 }),
    (bytes: Uint8Array<ArrayBuffer>) => partial(bytes, 'bytes 1-2/9'),
    (bytes: Uint8Array<ArrayBuffer>, range: string) =>
      partial(bytes.subarray(1), range),
    (bytes: Uint8Array<ArrayBuffer>, range: string) =>
      partial(new Uint8Array(bytes.length + 1), range),
  ]) {
    lab.partial = broken
    assert.equal(await lab.load(fixture(2)), undefined)
    assert.equal(lab.ranges.length, 1)
  }
  assert.equal(lab.writes, 3)
})

test('Cache corruption, quota and a server ignoring Range cannot change the result', async (t) => {
  const lab = new Lab(t)
  lab.denied = true
  assert.equal(await lab.load(), undefined)
  assert.equal(lab.requests.length, 0)
  lab.denied = false
  lab.quota = true
  assert.deepEqual(await lab.load(), lab.current.bytes)
  assert.equal(lab.writes, 0)
  lab.quota = false
  await lab.load()
  const key = Array.from(lab.entries.keys()).find((k) =>
    k.endsWith(hash('sha256', Buffer.alloc(4096, 7))),
  )!
  assert(key)
  for (const size of [4096, 10, 4097]) {
    lab.entries.set(key, new Response(new Uint8Array(size)))
    assert.deepEqual(await lab.load(), lab.current.bytes)
    assert.equal(lab.total, lab.current.bytes.length - 12000 - 8192)
  }
  lab.noRange = true
  assert.deepEqual(await lab.load(), lab.current.bytes)
  assert.equal(lab.total, lab.current.bytes.length)
})

test('Bound fragmented range requests and evict only managed application entries', async (t) => {
  const lab = new Lab(t)
  const files = (pr: number) => [
    file('dist/index.html', 1, pr),
    ...Array.from({ length: 40 }, (_, i) =>
      file(
        'server/' + String(i).padStart(3, '0'),
        i % 2 === 0 ? 4096 : 5,
        i + pr * (i % 2),
      ),
    ),
  ]
  await lab.load(fixture(1, 'team/many', files(1)))
  lab.entries.set(lab.origin + '/unrelated', new Response('keep'))
  const next = fixture(2, 'team/many', files(2))
  assert.deepEqual(await lab.load(next), next.bytes)
  assert(lab.ranges.length > 0 && lab.ranges.length <= 8)
  assert(lab.total < next.bytes.length)
  const key = Array.from(lab.entries.keys())[0]!
  for (let i = 0; i < 300; i++)
    lab.entries.set(
      key.slice(0, -64) + i.toString(16).padStart(64, '0'),
      new Response('old'),
    )
  await lab.load()
  assert(lab.entries.size <= 257)
  assert(lab.entries.has(lab.origin + '/unrelated'))
  for (let i = 0; i < 70; i++)
    lab.entries.set(
      key.slice(0, -64).replace('/4096/', '/1048576/') +
        i.toString(16).padStart(64, '0'),
      new Response('old'),
    )
  await lab.load()
  let retained = 0
  for (const name of lab.entries.keys())
    if (name.includes('/.potty/review-public/'))
      retained += Number(name.split('/').at(-2))
  assert(retained <= 64 * 1024 * 1024 && retained >= 63 * 1024 * 1024)
})

test('Do not start a later byte range after expiry or wait for cancelled cache reads', async (t) => {
  const lab = new Lab(t)
  await lab.load()
  const controller = new AbortController()
  const original = lab.cache.match
  lab.cache.match = async () => {
    controller.abort()
    return new Promise<undefined>(() => {})
  }
  await assert.rejects(lab.load(lab.current, controller.signal))
  assert.equal(lab.total, 0)
  lab.cache.match = original
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  lab.changes = () => {
    now = lab.current.metadata.expiresAt
  }
  await assert.rejects(lab.load(fixture(2)), /expired/)
  assert.equal(lab.ranges.length, 1)
})

test('Abort during a body read and expiry during a transfer prevent cache writes and return', async (t) => {
  const lab = new Lab(t)
  const controller = new AbortController()
  lab.sidecar = () =>
    new Response(
      new ReadableStream({
        pull() {
          controller.abort()
        },
      }),
    )
  await assert.rejects(lab.load(lab.current, controller.signal))
  lab.sidecar = () => new Response(lab.current.layer)
  lab.changes = () => {
    t.mock.method(Date, 'now', () => lab.current.metadata.expiresAt)
  }
  await assert.rejects(lab.load(), /expired/)
  assert.equal(lab.writes, 0)
})
