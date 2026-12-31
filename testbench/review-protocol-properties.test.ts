import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as fc from 'fast-check'
import * as emitted from '../dist/runtime/packages/protocol/review.mjs'
import { generation } from './generation.ts'

const {
  reviewMetadata,
  reviewManifest,
  serviceOrder,
  encodeReview,
  parseReview,
  MAX_REVIEW_BYTES,
  MAX_REVIEW_FILES,
  MAX_REVIEW_HEADER,
}: typeof import('../packages/protocol/src/review.ts') = emitted

const service = { argv: ['/app', 'input'], port: 8080, paths: ['/api'] }
const config = {
  version: 1,
  runtime: 'node',
  services: { app: service },
  preview: { service: 'app' },
}
const manifest = {
  version: 1,
  runtime: 'node',
  memoryMiB: 384,
  network: 'offline',
  services: { app: { ...service, cwd: '.', dependsOn: [], restart: 'never' } },
  preview: { service: 'app', layout: 'split' },
  editable: [],
}
const file = (path: string, bytes: Uint8Array = new Uint8Array()) => ({
  path,
  bytes,
})
const index = file('dist/index.html', Uint8Array.of(10))
const script = file('server/input', Uint8Array.of(0, 255))
const inventory = [
  { path: index.path, size: 1 },
  { path: script.path, size: 2 },
]
const payload = Uint8Array.of(10, 0, 255)

// Independent encoder for framing checks. Build even deliberately invalid
// headers without passing through any of the production validators.
function frame(header: string | Uint8Array, body: Uint8Array = payload) {
  const raw = Buffer.from(header)
  const prefix = Buffer.alloc(12)
  prefix.write('POTTY01\n', 'ascii')
  prefix.writeUInt32BE(raw.length, 8)
  return Uint8Array.from(Buffer.concat([prefix, raw, body]))
}

test('portable UTF-8 bytes match an independent frame and survive a nonzero view offset', () => {
  fc.assert(
    fc.property(
      fc.constantFrom('fastapi', 'node'),
      fc.constantFrom('app', 'split', 'terminal'),
      fc.integer({ min: 256, max: 1024 }),
      fc.integer({ min: 1024, max: 65535 }),
      fc.string({
        unit: fc.constantFrom('a', '👍', 'Ω', '"', '\\', ' '),
        maxLength: 40,
      }),
      fc.array(fc.uint8Array({ maxLength: 160 }), {
        minLength: 2,
        maxLength: 8,
      }),
      (runtime, layout, memoryMiB, port, arg, parts) => {
        const entries = parts.map((bytes, i) =>
          file(i ? 'server/file' + i : index.path, bytes),
        )
        const app = {
          argv: ['/bin/runner', arg],
          port,
          paths: ['/api', '/assets'],
          health: '/ready',
          cwd: 'work',
          dependsOn: [],
          restart: 'on-failure',
        }
        const expected = {
          version: 1,
          runtime,
          memoryMiB,
          network: 'offline',
          services: { app },
          preview: { service: 'app', layout },
          editable: ['file1'],
        }
        const files = entries.map(({ path, bytes }) => ({
          path,
          size: bytes.length,
        }))
        const bytes = frame(
          JSON.stringify({ manifest: expected, files }),
          Buffer.concat(parts),
        )
        assert.deepEqual(encodeReview(expected, entries), bytes)
        const padded = new Uint8Array(bytes.length + 12).fill(0xff)
        padded.set(bytes, 5)
        const parsed = parseReview(padded.subarray(5, 5 + bytes.length))
        assert.deepEqual(parsed, { manifest: expected, files: entries })
        assert.deepEqual(encodeReview(parsed.manifest, parsed.files), bytes)
        const reordered = files.with(-1, {
          size: files.at(-1)!.size,
          path: files.at(-1)!.path,
        })
        const ambiguous = frame(
          JSON.stringify({ manifest: expected, files: reordered }),
          Buffer.concat(parts),
        )
        assert.throws(
          () => parseReview(ambiguous),
          /Noncanonical review header/,
        )
      },
    ),
    generation(0x50525431, 32),
  )
})

test('accepted single-byte changes remain canonical and all truncations fail', () => {
  const header = JSON.stringify({ manifest, files: inventory })
  const bytes = frame(header)
  fc.assert(
    fc.property(
      fc.nat(bytes.length - 1),
      fc.integer({ min: 1, max: 255 }),
      (i, mask) => {
        const corrupt = bytes.slice()
        corrupt[i] = bytes[i]! ^ mask
        assert.throws(() => parseReview(bytes.subarray(0, i)))
        assert.throws(() => parseReview(Uint8Array.from([...bytes, mask])))
        if (i < 12) return assert.throws(() => parseReview(corrupt))
        // Arbitrary file bytes and some changed headers can still be valid.
        // Authenticity is checked separately by the trusted metadata digest.
        let parsed
        try {
          parsed = parseReview(corrupt)
        } catch (error) {
          assert(error instanceof Error)
          return
        }
        assert.deepEqual(encodeReview(parsed.manifest, parsed.files), corrupt)
      },
    ),
    generation(0x50525432, 60),
  )
})

test('a header has one canonical spelling and file order, with no trailing or hidden data', () => {
  const header = JSON.stringify({ manifest, files: inventory })
  const good = frame(header)
  const invalid = Buffer.from(header)
  invalid[invalid.indexOf('"input"') + 1] = 255
  for (const raw of [
    invalid,
    '\ufeff' + header,
    ' ' + header,
    header + ' ',
    '{"manifest":{},' + header.slice(1),
    JSON.stringify({ files: inventory, manifest }),
    JSON.stringify({ manifest: config, files: inventory }),
    JSON.stringify({ manifest, files: inventory, credentials: false }),
    JSON.stringify({
      manifest: { ...manifest, editable: ['missing'] },
      files: inventory,
    }),
  ])
    assert.throws(() => parseReview(frame(raw)))
  assert.deepEqual(parseReview(good).files, [index, script])
  for (let i = 0; i < 8; i++) {
    const bad = good.slice()
    bad[i] = 255
    assert.throws(() => parseReview(bad), /Invalid review artifact/)
  }
  for (const length of [good.length, 1048577, 0xffffffff]) {
    const bad = good.slice()
    new DataView(bad.buffer).setUint32(8, length)
    assert.throws(() => parseReview(bad), /Invalid review header/)
  }
  assert.throws(
    () => parseReview(good.subarray(0, 11)),
    /Invalid review artifact/,
  )
  assert.throws(() => parseReview(frame('', new Uint8Array())), SyntaxError)
  assert.throws(() => parseReview(frame(header, new Uint8Array())), /Truncated/)
  assert.throws(() => parseReview(frame(' '.repeat(1048576))), SyntaxError)
  assert.throws(
    () => parseReview(frame(' '.repeat(1048577))),
    /Invalid review header/,
  )
  assert.throws(
    () => parseReview(new Uint8ClampedArray(good) as unknown as Uint8Array),
    /Invalid review artifact/,
  )
  assert.throws(() => parseReview(good.slice(0, -1)), /Truncated/)
  assert.throws(
    () => parseReview(frame(header, Uint8Array.of(10, 0, 255, 1))),
    /Unexpected data/,
  )
  for (const files of [
    null,
    {},
    [],
    [inventory[0]],
    [inventory[1]],
    inventory.toReversed(),
    [...inventory, ...inventory],
    [inventory[0], { ...inventory[1], mode: 1 }],
    ...[-1, 0.5, 67108865, '2', null].map((size) => [
      inventory[0],
      { path: script.path, size },
    ]),
  ])
    assert.throws(() => parseReview(frame(JSON.stringify({ manifest, files }))))
})

test('wire size checks include the prefix and header in the 64 MiB limit', () => {
  // Only write the small header. Decode the rest as an untouched zero-filled
  // view so the suite never copies a full 64 MiB payload on the success path.
  const limit = 67108864
  const bytes = new Uint8Array(limit + 1)
  const describe = (size: number) =>
    frame(
      JSON.stringify({
        manifest,
        files: [
          { path: index.path, size: 0 },
          { path: script.path, size },
        ],
      }),
      new Uint8Array(),
    )
  const header = describe(limit - describe(limit).length)
  bytes.set(header)
  assert.equal(
    parseReview(bytes.subarray(0, limit)).files[1]!.bytes.length,
    limit - header.length,
  )
  assert.throws(() => parseReview(bytes), /Invalid review artifact/)
  assert.throws(
    () =>
      encodeReview(config, [
        index,
        file(script.path, bytes.subarray(0, limit)),
      ]),
    /exceeds limits/,
  )
})

test('inventory paths are bounded, ordered and non-overlapping at every depth', () => {
  const long =
    'server/' + 'a'.repeat(96) + '/' + 'b'.repeat(96) + '/' + 'c'.repeat(39)
  for (const path of [
    long,
    'server/@pkg/A_b-C2+.js',
    'server/key.key.js',
    'server/ID_RSA.pub',
    'server/not__potty',
  ]) {
    const entries = [index, file(path)]
    assert.deepEqual(parseReview(encodeReview(config, entries)).files, entries)
  }
  for (const path of [
    long + 'x',
    'server/' + 'a'.repeat(97),
    'other/file',
    'other/server/file',
    'dist2/file',
    'server2/file',
    'server/',
    'server/.hidden',
    'server/a//b',
    'server/../escape',
    'server/%41',
    'server/x:y',
    'server/a\\b',
    'server/abc?',
    'server/../__potty',
    'server/_/__POTTY/file',
    'server/id_rsa',
    'server/id_dsa',
    'server/id_ecdsa',
    'server/ID_ED25519',
    'server/private.PEM',
    'server/sub/test.p12',
    'server/x.pfx',
    'server/y.key',
    'server/dir.key/sub',
  ])
    assert.throws(() => encodeReview(config, [index, file(path)]), Error, path)
  for (const entries of [
    [],
    [index],
    [script],
    [script, index],
    [index, script, script],
    [index, script, file('server/input/nested/file')],
    [index, file('server/d/f'), file('server/d/f.other'), file('server/d/f/g')],
    [file('dist/test'), script],
    [index, file('dist/other')],
  ])
    assert.throws(() => encodeReview(config, entries))
  assert.throws(
    () => encodeReview({ ...config, editable: ['missing'] }, [index, script]),
    /editable/,
  )
  assert.throws(
    () =>
      encodeReview({ ...config, editable: ['input'] }, [
        index,
        file(script.path, new Uint8Array(1048577)),
      ]),
    /1 MiB/,
  )
  assert.deepEqual(
    [MAX_REVIEW_BYTES, MAX_REVIEW_HEADER, MAX_REVIEW_FILES],
    [67108864, 1048576, 4096],
  )
  const entries = [
    index,
    ...Array.from({ length: 4095 }, (_, i) =>
      file('server/i' + String(i).padStart(4, '0')),
    ),
  ]
  assert.equal(parseReview(encodeReview(config, entries)).files.length, 4096)
  assert.throws(
    () => encodeReview(config, [...entries, file('server/x')]),
    /file count/,
  )
  const suffix = '/' + ('h'.repeat(75) + '/').repeat(2) + 'h'.repeat(75)
  const oversized = [
    index,
    ...entries.slice(1).map((entry) => file(entry.path + suffix)),
  ]
  assert.throws(() => encodeReview(config, oversized), /exceeds limits/)
})

test('the legacy form grants no permissions and the generated manifest owns its arrays', () => {
  for (const [command, runtime] of [
    ['/usr/local/bin/python3', 'fastapi'],
    ['/usr/local/bin/node', 'node'],
  ] as const) {
    const argv = [command, 'x'],
      backend = ['/api']
    const parsed = reviewManifest({ argv, port: 8080, backend })
    argv.pop()
    backend.push('/unsafe')
    assert.deepEqual(parsed, {
      ...manifest,
      runtime,
      services: { app: { ...manifest.services.app, argv: [command, 'x'] } },
    })
  }
  const input = {
    ...config,
    editable: ['input'],
    services: {
      app: { ...structuredClone(service), dependsOn: [] as string[] },
    },
  }
  const parsed = reviewManifest(input)
  input.editable.push('another')
  input.services.app.dependsOn.push('untrusted')
  input.services.app.argv[1] = 'bad'
  input.services.app.paths.push('/all')
  assert.deepEqual(parsed, { ...manifest, editable: ['input'] })
  for (const value of [
    null,
    [],
    {},
    Object.assign(Object.create(null), config),
    { ...service, backend: ['/'] },
    {
      argv: service.argv,
      port: service.port,
      backend: service.paths,
      network: 'private',
    },
  ])
    assert.throws(() => reviewManifest(value))
})

test('closed configuration rejects privilege fields and invalid route or launch limits', () => {
  const second = { ...service, port: 8081, paths: ['/second'] }
  assert.throws(
    () =>
      reviewManifest({
        ...config,
        services: { app: service, 'bad:name': second },
      }),
    /Invalid service name/,
  )
  assert.throws(
    () =>
      reviewManifest({
        ...config,
        services: { app: service, extra: { ...second, port: service.port } },
      }),
    /Duplicate service port/,
  )
  assert.throws(
    () =>
      reviewManifest({
        ...config,
        services: { app: service, extra: { ...second, paths: service.paths } },
      }),
    /Duplicate service route/,
  )
  assert.throws(
    () => reviewManifest({ ...config, preview: { service: ['app'] } }),
    /Invalid review configuration/,
  )
  for (const patch of [
    { version: 2 },
    { network: 'internet' },
    { network: null },
    { credentials: {} },
    { memoryMiB: 255 },
    { memoryMiB: 1025 },
    { memoryMiB: 300.25 },
    { memoryMiB: '256' },
    { runtime: 'native' },
    { editable: ['../other'] },
    { preview: { service: 'app', layout: 'unknown' } },
    { preview: { service: 'app', origin: 'https://test.invalid' } },
    { preview: { service: 'absent' } },
    { development: 'app' },
    { development: 'unknown' },
    { development: ['app'] },
    { preview: null },
    { services: null },
    { services: [] },
    { services: {} },
  ])
    assert.throws(
      () => reviewManifest({ ...config, ...patch }),
      Error,
      JSON.stringify(patch),
    )
  for (const name of [
    '',
    '9app',
    '-bad',
    'constructor',
    'a'.repeat(33),
    'a_b',
    'A',
    'a!',
    'a.b',
    'toString',
  ]) {
    assert.throws(() =>
      reviewManifest({
        ...config,
        services: { [name]: service },
        preview: { service: name },
      }),
    )
  }
  const inspect = (patch: object) =>
    reviewManifest({ ...config, services: { app: { ...service, ...patch } } })
  for (const patch of [
    { secrets: [] },
    { port: 1023 },
    { port: 65536 },
    { port: 1024.5 },
    { port: '8080' },
    { argv: [] },
    { argv: 'foo' },
    { argv: ['/'] },
    { argv: ['relative'] },
    { argv: ['/ok', 1] },
    { argv: ['/ok', ['arg']] },
    { argv: ['/ok', 'a'.repeat(1025)] },
    { argv: Array(33).fill('/bin/run') },
    ...['\0', '\u001f', '\u007f', '\ud800', '\udfff'].map((x) => ({
      argv: ['/bin/run', x],
    })),
    { paths: [] },
    { paths: ['/a', '/a'] },
    { paths: Array.from({ length: 17 }, (_, i) => '/' + i) },
    ...['api', '//host', '/a//b', '/../etc', '/a?x', '/__potty', ''].map(
      (path) => ({ paths: [path] }),
    ),
    { cwd: '../a' },
    { cwd: '' },
    { health: '' },
    { health: 'https://test.invalid' },
    { health: 0 },
    { restart: 'always' },
    { dependsOn: 'app' },
    { dependsOn: ['app'] },
    { dependsOn: ['missing'] },
  ])
    assert.throws(() => inspect(patch), Error, JSON.stringify(patch))
  for (const port of [1024, 65535]) {
    const argv = ['/bin/run', ...Array(31).fill('a'.repeat(1024))]
    const paths = Array.from({ length: 16 }, (_, i) => (i ? '/' + i : '/'))
    const app = {
      argv,
      paths,
      port,
      health: '/',
      cwd: 'src/server',
      restart: 'on-failure',
    }
    assert.deepEqual(inspect(app).services.app, { ...app, dependsOn: [] })
  }
})

test('dependency chains start once in order and development is never implicit', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 7 }),
      fc.nat(4095),
      (count, flags) => {
        const names = Array.from({ length: count }, (_, i) => 'svc-' + i)
        const services: Record<string, unknown> = {}
        for (let i = count - 1; i >= 0; i--) {
          const dependsOn = names
            .slice(0, i)
            .filter((_, j) => j === i - 1 || flags & (1 << j))
          services[names[i]!] = {
            ...service,
            port: 5000 + i,
            paths: ['/' + i],
            dependsOn,
          }
        }
        const dev = 'dev-' + 'a'.repeat(28)
        const launch = {
          ...service,
          port: 6000,
          paths: ['/0'],
          dependsOn: names,
        }
        const input = {
          ...config,
          services: { [dev]: launch, ...services },
          preview: { service: 'svc-0' },
          development: dev,
        }
        const parsed = reviewManifest(input)
        assert.deepEqual(serviceOrder(parsed, false), names)
        assert.deepEqual(serviceOrder(parsed, true), [...names, dev])
        const change = (name: string, dependsOn: string[]) => ({
          ...input,
          services: {
            ...input.services,
            [name]: {
              ...service,
              port: name === dev ? 6000 : 5000,
              paths: ['/0'],
              dependsOn,
            },
          },
        })
        assert.throws(
          () => reviewManifest(change('svc-0', [dev])),
          /Unavailable/,
        )
        assert.throws(() => reviewManifest(change(dev, [dev])), /Circular/)
        assert.throws(
          () => reviewManifest(change('svc-0', [names.at(-1)!])),
          /Circular/,
        )
        assert.throws(
          () => reviewManifest(change(dev, ['svc-0', 'svc-0'])),
          /Invalid/,
        )
      },
    ),
    generation(0x50525433, 16),
  )
})

test('trusted metadata fixes identity, visibility, size and expiry at exact boundaries', () => {
  const base = {
    version: 1,
    repository: 'org/repo',
    pr: 1,
    sha: 'a'.repeat(40),
    digest: '0'.repeat(64),
    bytes: 1,
    visibility: 'private',
    expiresAt: 1,
  }
  for (const repository of [
    'A/B',
    '9/0',
    'test/.github',
    'a/b-c_d.e',
    'z' + '-'.repeat(38) + '/' + 'a'.repeat(100),
  ]) {
    for (const visibility of ['private', 'public']) {
      const valid = {
        ...base,
        repository,
        visibility,
        pr: Number.MAX_SAFE_INTEGER,
        bytes: 67108864,
        expiresAt: Number.MAX_SAFE_INTEGER,
      }
      assert.deepEqual(reviewMetadata(valid, 0), valid)
    }
  }
  assert.deepEqual(reviewMetadata(base, 0), base)
  assert.throws(() => reviewMetadata(base, 1), /expired/)
  assert.throws(() => reviewMetadata(base, 2), /expired/)
  for (const patch of [
    { version: 2 },
    { origin: 'https://test.invalid' },
    { pr: 0 },
    { pr: 1.5 },
    { pr: '1' },
    { pr: Number.MAX_SAFE_INTEGER + 1 },
    { bytes: 0 },
    { bytes: 67108865 },
    { expiresAt: 0 },
    { expiresAt: 1.25 },
    { expiresAt: Infinity },
    { visibility: 'internal' },
    { sha: 'A'.repeat(40) },
    { digest: 'G'.repeat(64) },
    ...[
      'o/.',
      'o/..',
      '../bad',
      'owner/repo/name',
      '-o/p',
      'o/?',
      'o/',
      'o/+',
      'o_/abc',
      'a'.repeat(40) + '/x',
      'x/' + 'x'.repeat(101),
    ].map((repository) => ({ repository })),
    ...[39, 41].map((n) => ({ sha: '0'.repeat(n) })),
    ...[63, 65].map((n) => ({ digest: 'f'.repeat(n) })),
    { sha: [base.sha] },
    { digest: [base.digest] },
    { repository: [base.repository] },
  ])
    assert.throws(
      () => reviewMetadata({ ...base, ...patch }, -1),
      Error,
      JSON.stringify(patch),
    )
})
