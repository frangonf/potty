import { test } from 'node:test'
import assert from 'node:assert/strict'
import { reviewCapabilities } from '../packages/session/src/capabilities.ts'
import { build } from 'esbuild'

function synthetic() {
  const unexpected = () => {
    throw Error('A preflight must not use a resource')
  }
  return {
    isSecureContext: true,
    document: { createElement: unexpected },
    Worker: unexpected,
    MessageChannel: unexpected,
    crypto: { subtle: { digest: unexpected }, randomUUID: unexpected },
    WebAssembly: { promising: unexpected, Suspending: unexpected },
    Request: { prototype: { body: null } },
    Response: { prototype: { body: null } },
    ReadableStream: unexpected,
    fetch: unexpected,
    AbortSignal: { any: unexpected, timeout: unexpected },
    Promise: { withResolvers: unexpected },
    navigator: { serviceWorker: { register: unexpected } },
    caches: { open: unexpected },
  }
}
function check(extra: Record<string, unknown> = {}) {
  return reviewCapabilities(
    Object.assign(synthetic(), extra) as unknown as typeof globalThis,
  )
}

test('standalone discovery does not start a worker, ask for storage, register a display or import the runtime', async () => {
  const { metafile } = await build({
    entryPoints: ['packages/session/src/capabilities.ts'],
    platform: 'browser',
    format: 'esm',
    bundle: true,
    metafile: true,
    write: false,
  })
  assert.deepEqual(Object.keys(metafile.inputs), [
    'packages/session/src/capabilities.ts',
  ])
  assert.deepEqual(check(), {
    execution: true,
    display: true,
    uploads: 'native',
    cacheStorage: true,
    missing: [],
  })
  const local = reviewCapabilities()
  assert(!local.execution && !local.display)
  assert(local.missing.includes('window'))
})

test('a remote display and a local Linux guest have separate requirements', () => {
  const guest = check({ navigator: {} })
  assert.equal(guest.execution, true)
  assert.equal(guest.display, false)
  assert.deepEqual(guest.missing, ['service-worker'])
  for (const extra of [
    { WebAssembly: undefined },
    { WebAssembly: { promising: () => {} } },
    { WebAssembly: { Suspending: () => {} } },
    { Worker: null },
  ]) {
    const display = check(extra)
    assert.equal(display.execution, false)
    assert.equal(display.display, true)
    assert.deepEqual(display.missing, 'Worker' in extra ? ['worker'] : ['jspi'])
  }
  for (const name of [
    'isSecureContext',
    'document',
    'crypto',
    'MessageChannel',
    'Request',
    'Response',
    'ReadableStream',
    'fetch',
    'AbortSignal',
    'Promise',
  ]) {
    const result = check({ [name]: undefined })
    assert.equal(result.execution, false, name)
    assert.equal(result.display, false, name)
    assert(result.missing.length)
  }
})

test('blocked storage, inaccessible frames and explicit Firefox uploads are described without granting access', () => {
  const scope = synthetic()
  Object.defineProperty(scope, 'caches', {
    get() {
      throw Error('disabled')
    },
  })
  assert.deepEqual(reviewCapabilities(scope as unknown as typeof globalThis), {
    ...check(),
    cacheStorage: false,
  })
  Object.defineProperty(scope.navigator, 'serviceWorker', {
    get() {
      throw Error('disabled')
    },
  })
  assert.equal(
    reviewCapabilities(scope as unknown as typeof globalThis).display,
    false,
  )
  const inaccessible = new Proxy(scope, {
    get() {
      throw Error('cross-origin frame')
    },
  })
  assert.equal(
    reviewCapabilities(inaccessible as unknown as typeof globalThis).execution,
    false,
  )
  assert.deepEqual(check({ Request: { prototype: {} } }), {
    ...check(),
    uploads: 'bounded-fetch',
  })
  assert.equal(check({ Request: undefined }).uploads, 'unavailable')
})
