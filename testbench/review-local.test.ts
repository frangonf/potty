import { test } from 'node:test'
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { getEventListeners } from 'node:events'
import { encodeReview } from '../dist/runtime/packages/protocol/review.mjs'
import * as sdk from '../dist/runtime/packages/session/environment.mjs'
const { readArtifact, inspectArtifact } =
  sdk as typeof import('../packages/session/src/environment.ts')
const bytes = new Uint8Array(
  encodeReview(
    {
      argv: ['/usr/local/bin/node', 'index.js'],
      port: 8080,
      backend: ['/api'],
    },
    [
      { path: 'dist/index.html', bytes: Uint8Array.of(60, 47, 62) },
      { path: 'server/index.js', bytes: Uint8Array.of(0, 255) },
    ],
  ),
)
const sha256 = hash('sha256', bytes)
test('a selected file can be verified without a worker, upload, storage or publisher metadata', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('Network disabled')
  })
  const file = new File([bytes], '../anything.potty', { type: 'text/html' })
  const result = await readArtifact(file, { sha256 })
  assert.deepEqual(result, { bytes, sha256 })
  assert.equal(inspectArtifact(result.bytes).runtime, 'node')
  result.bytes.fill(0)
  assert.deepEqual((await readArtifact(file)).bytes, bytes)
  await assert.rejects(readArtifact(file, { sha256: 'f'.repeat(64) }), /digest/)
  await assert.rejects(readArtifact(file, { sha256: 'abc' }), /digest/)
  await assert.rejects(readArtifact(new Blob([bytes.slice(0, -1)])))
  assert.equal(fetch.mock.callCount(), 0)
})

test('local inspection caps input before opening a stream and checks the exact byte count', async () => {
  for (const size of [0, -1, 1.5, NaN, 64 * 1024 * 1024 + 1]) {
    let opened = false
    const file = Object.defineProperties(new Blob([bytes]), {
      size: { value: size },
      stream: {
        value() {
          opened = true
          throw Error('Should not read')
        },
      },
    })
    await assert.rejects(readArtifact(file), /size/)
    assert.equal(opened, false)
  }
  for (const offset of [-1, 1]) {
    const file = Object.defineProperty(new Blob([bytes]), 'size', {
      value: bytes.length + offset,
    })
    await assert.rejects(readArtifact(file), /size|Truncated/)
  }
})

test('cancelling local inspection releases a stalled stream without waiting for the producer', async () => {
  const controller = new AbortController()
  let cancelled = false
  const started = Promise.withResolvers<void>()
  const file = Object.defineProperty(new Blob([bytes]), 'stream', {
    value() {
      return new ReadableStream({
        pull() {
          started.resolve()
          return new Promise<void>(() => {})
        },
        cancel() {
          cancelled = true
          return new Promise<void>(() => {})
        },
      })
    },
  })
  const pending = readArtifact(file, { signal: controller.signal })
  await started.promise
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(cancelled, true)
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0)
  await assert.rejects(readArtifact(file, { signal: controller.signal }), {
    name: 'AbortError',
  })
})
