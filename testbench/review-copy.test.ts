import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { encodeReview, parseReview } from '../packages/protocol/src/review.ts'
import * as sdk from '../dist/runtime/packages/session/environment.mjs'
const { deriveArtifact, readArtifact, inspectArtifact, createEnvironment } =
  sdk as typeof import('../packages/session/src/environment.ts')

const encode = (text: string) => new TextEncoder().encode(text)
const file = (path: string, value: string) => ({ path, bytes: encode(value) })
const settings = {
  version: 1,
  runtime: 'node',
  services: {
    api: {
      port: 4500,
      argv: ['/usr/local/bin/node', 'app.mjs'],
      paths: ['/api'],
    },
  },
  preview: { service: 'api' },
  editable: ['src/message.txt', 'logo.bin'],
}
function sample() {
  const files = [
    file('dist/index.html', '<h1>Title</h1>'),
    file('server/app.mjs', '// server code'),
    file('server/logo.bin', '\0\0image'),
    file('server/src/message.txt', 'old\r\n'),
  ]
  const bytes = encodeReview(settings, files)
  return { bytes, sha256: hash('sha256', bytes) }
}

test('a runnable file copy is canonical and includes only the explicitly selected saved edits', async () => {
  const source = sample()
  const copy = await deriveArtifact(source, [
    file('src/message.txt', 'new\r\n'),
  ])
  assert.notEqual(copy.sha256, source.sha256)
  assert.equal(hash('sha256', copy.bytes), copy.sha256)
  assert.deepEqual(source, sample())
  const parsed = parseReview(copy.bytes)
  const original = parseReview(source.bytes)
  assert.deepEqual(parsed.manifest, original.manifest)
  assert.deepEqual(parsed.files.slice(0, 3), original.files.slice(0, 3))
  assert.deepEqual(
    parsed.files.at(-1),
    file('server/src/message.txt', 'new\r\n'),
  )
  assert.deepEqual(
    await readArtifact(new Blob([new Uint8Array(copy.bytes)]), {
      sha256: copy.sha256,
    }),
    copy,
  )
  assert.deepEqual(Object.keys(copy).sort(), ['bytes', 'sha256'])
  const binary = { path: 'logo.bin', bytes: Uint8Array.of(0, 255, 1) }
  const other = await deriveArtifact(source, [
    binary,
    file('src/message.txt', ''),
  ])
  assert.deepEqual(parseReview(other.bytes).files[2]?.bytes, binary.bytes)
  assert.deepEqual(
    await deriveArtifact(copy, [binary, file('src/message.txt', '')]),
    other,
  )
  const unchanged = await deriveArtifact(source, [])
  assert.deepEqual(unchanged, source)
  assert.notEqual(unchanged.bytes.buffer, source.bytes.buffer)
})

test('the copy cannot widen the editable selection, carry permissions or bypass either file budget', async () => {
  for (const path of [
    'dist/index.html',
    '../app.mjs',
    'src/../app.mjs',
    'app.mjs',
    'server/logo.bin',
    'src/other.txt',
    '.env',
  ]) {
    await assert.rejects(deriveArtifact(sample(), [file(path, 'blocked')]))
  }
  const row = file('logo.bin', '')
  await assert.rejects(deriveArtifact(sample(), [row, row]), /Duplicate/)
  await assert.rejects(
    deriveArtifact(sample(), [Object.assign(row, { extra: 1 })]),
    /Invalid project/,
  )
  const full = { path: 'logo.bin', bytes: new Uint8Array(1024 * 1024) }
  await assert.rejects(deriveArtifact(sample(), [full]), /1 MiB/)
  const fits = await deriveArtifact(sample(), [
    full,
    file('src/message.txt', ''),
  ])
  assert.equal(
    parseReview(fits.bytes).files[2]?.bytes.length,
    full.bytes.length,
  )
  await assert.rejects(
    deriveArtifact(sample(), [full, file('src/message.txt', 'x')]),
    /1 MiB/,
  )
  const bad = { ...sample(), sha256: 'f'.repeat(64) }
  await assert.rejects(deriveArtifact(bad, []), /digest/i)
  await assert.rejects(
    deriveArtifact({ ...bad, sha256: 'id' }, []),
    /digest|artifact/i,
  )
  const malformed = Uint8Array.of(1, 2, 3)
  await assert.rejects(
    deriveArtifact({ bytes: malformed, sha256: hash('sha256', malformed) }, []),
    /artifact/i,
  )
})

test('the copy takes ownership before yielding and cancellation never hands out stale bytes', async () => {
  const artifact = sample()
  const change = file('logo.bin', 'original')
  const work = deriveArtifact(artifact, [change])
  change.path = 'app.mjs'
  change.bytes.fill(66)
  artifact.bytes.fill(65)
  artifact.sha256 = 'b'.repeat(64)
  assert.deepEqual(
    await work,
    await deriveArtifact(sample(), [file('logo.bin', 'original')]),
  )
  const owner = new AbortController()
  const pending = deriveArtifact(sample(), [], owner.signal)
  owner.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  await assert.rejects(deriveArtifact(sample(), [], owner.signal), {
    name: 'AbortError',
  })
})
test('a same-origin editor can exchange artifact views and edits with another JavaScript realm', async () => {
  const local = sample()
  const foreign = runInNewContext(
    'bytes => new Uint8Array([41, ...bytes, 42]).subarray(1, -1)',
  ) as (bytes: Uint8Array) => Uint8Array
  const source = { ...local, bytes: foreign(local.bytes) }
  assert(!Uint8Array.prototype.isPrototypeOf(source.bytes))
  assert.deepEqual(inspectArtifact(source.bytes), inspectArtifact(local.bytes))
  const edit = { path: 'src/message.txt', bytes: foreign(encode('Detached')) }
  const owner = createEnvironment({
    artifact: source,
    changes: [edit],
    disk: {
      url: '/disk',
      bytes: 4096,
      sha256: '0'.repeat(64),
      ranges: [[4096, '0'.repeat(64)]],
      prefetch: [],
    },
  })
  assert.equal(owner.state, 'idle')
  await owner.dispose()
  const copying = deriveArtifact(source, [edit])
  source.bytes.fill(0)
  edit.bytes.fill(0)
  const copy = await copying
  assert.deepEqual(
    copy,
    await deriveArtifact(local, [file(edit.path, 'Detached')]),
  )
})

test('cross-realm byte checks reject array lookalikes, spoofed tags and wider elements', async () => {
  const source = sample()
  for (const impostor of [
    Object.create(Uint8Array.prototype),
    { [Symbol.toStringTag]: 'Uint8Array', length: 1, byteLength: 1, 0: 1 },
    Object.defineProperty(new Int8Array(1), Symbol.toStringTag, {
      value: 'Uint8Array',
    }),
    new DataView(new ArrayBuffer(16)),
    new Uint8ClampedArray(3),
    new Uint16Array(3),
    new Proxy(new Uint8Array(3), {}),
  ]) {
    assert.throws(() => inspectArtifact(impostor), /Invalid review artifact/)
    await assert.rejects(
      deriveArtifact(source, [{ path: 'logo.bin', bytes: impostor }]),
      /Invalid project file/,
    )
  }
})
