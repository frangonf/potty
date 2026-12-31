import type { ReviewManifest } from '../dist/review-schema.mjs'
import { serviceOrder } from '../../protocol/src/review.ts'
import { validateDisk } from './review-disk.ts'
import type {
  RuntimeTarget,
  RuntimePreparation,
  RuntimePlan,
  PreparedRuntime,
} from './review-types.ts'

const live = {
  runtime: 'vite',
  memoryMiB: 512,
  service: 'api',
  port: 3000,
  entry: 'server.mjs',
} as const
export const viteLauncher = {
  port: 5173,
  entry: '/opt/vite/serve.mjs',
} as const

export function approved(input: RuntimeTarget): RuntimeTarget {
  const { runtime, memoryMiB, entry, service, port, ...other } = input
  if (runtime === 'vite') {
    if (
      Object.keys(other).length ||
      memoryMiB !== live.memoryMiB ||
      service !== live.service ||
      port !== live.port ||
      entry !== live.entry
    )
      throw Error('Unsupported runtime target')
    return { ...live }
  }
  if (
    Object.keys(other).length ||
    !['node', 'fastapi'].includes(runtime) ||
    !Number.isInteger(memoryMiB) ||
    memoryMiB < 256 ||
    memoryMiB > 1024 ||
    typeof service !== 'string' ||
    !/^[a-z][a-z0-9-]{0,31}$/.test(service) ||
    Object.hasOwn(Object.prototype, service) ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    typeof entry !== 'string' ||
    entry.length > 96 ||
    !(
      runtime === 'node'
        ? /^[a-zA-Z0-9_][a-zA-Z0-9_-]*\.(?:[cm]?js)$/
        : /^[a-zA-Z0-9_][a-zA-Z0-9_-]*\.py$/
    ).test(entry)
  )
    throw Error('Unsupported runtime target')
  return { runtime, memoryMiB, service, port, entry }
}

function sameLauncher(
  service: ReviewManifest['services'][string],
  expected: { port: number; entry: string },
) {
  return (
    service.port === expected.port &&
    service.argv.length === 2 &&
    service.argv[0] === '/usr/local/bin/node' &&
    service.argv[1] === expected.entry &&
    service.cwd === '.' &&
    service.restart === 'never'
  )
}

/** An untrusted manifest can suggest only inert data, never a preload command. */
export function runtimeTarget(
  manifest: ReviewManifest,
  mode: 'review' | 'development' = 'review',
): RuntimeTarget | undefined {
  try {
    const { runtime, memoryMiB } = manifest
    if (mode === 'development') {
      // The installed launcher fixes its proxy, root and HMR port. Accept
      // only this recipe. No project argument is sent to either process.
      const { api, vite } = manifest.services
      const order = serviceOrder(manifest, true)
      if (
        manifest.version !== 1 ||
        manifest.network !== 'offline' ||
        runtime !== 'node' ||
        memoryMiB !== live.memoryMiB ||
        manifest.preview.service !== live.service ||
        manifest.development !== 'vite' ||
        order.length !== 2 ||
        order[0] !== 'api' ||
        order[1] !== 'vite' ||
        !api ||
        !sameLauncher(api, live) ||
        !vite ||
        !sameLauncher(vite, viteLauncher) ||
        api.dependsOn.length !== 0 ||
        vite.dependsOn.length !== 1 ||
        vite.dependsOn[0] !== 'api' ||
        api.health !== '/api/notes' ||
        vite.health !== '/' ||
        api.paths.length !== 1 ||
        api.paths[0] !== '/api' ||
        vite.paths.length !== 1 ||
        vite.paths[0] !== '/'
      )
        return
      return { ...live }
    }
    if (mode !== 'review') return
    const order = serviceOrder(manifest, false)
    if (order.length !== 1) return
    const service = order[0]!
    const { argv, port, restart, cwd } = manifest.services[service]!
    if (
      restart !== 'never' ||
      cwd !== '.' ||
      argv.length !== 2 ||
      argv[0] !==
        (runtime === 'node' ? '/usr/local/bin/node' : '/usr/local/bin/python3')
    )
      return
    return approved({ runtime, memoryMiB, service, port, entry: argv[1]! })
  } catch {
    return
  }
}

const registry = new WeakMap<PreparedRuntime, (plan: RuntimePlan) => Worker>()
export function claim(handle: PreparedRuntime, plan: RuntimePlan): Worker {
  const take = registry.get(handle)
  if (!take) throw Error('Prepared runtime unavailable')
  return take(plan)
}

export function samePlan(a: RuntimePlan, b: RuntimePlan): boolean {
  return (
    a.assets === b.assets &&
    a.cache === b.cache &&
    JSON.stringify(approved(a.target)) === JSON.stringify(approved(b.target)) &&
    JSON.stringify(validateDisk(a.disk, (value) => value)) ===
      JSON.stringify(validateDisk(b.disk, (value) => value))
  )
}

/** Start a clean, offline interpreter with no PR files, grants or writable host mounts. */
export async function prepareRuntime(
  options: RuntimePreparation,
): Promise<PreparedRuntime> {
  const {
    target,
    disk,
    assets = '/potty/',
    cache = true,
    signal,
    idleMs = 120000,
    onProgress,
    ...other
  } = options
  if (
    Object.keys(other).length ||
    typeof cache !== 'boolean' ||
    typeof assets !== 'string' ||
    !Number.isSafeInteger(idleMs) ||
    idleMs < 1 ||
    idleMs > 300000 ||
    (onProgress !== undefined && typeof onProgress !== 'function')
  )
    throw Error('Invalid runtime preparation')
  signal?.throwIfAborted()
  function local(value: string) {
    const u = new URL(value, location.origin)
    if (
      u.origin !== location.origin ||
      !/^https?:$/.test(u.protocol) ||
      u.username ||
      u.password ||
      u.search ||
      u.hash
    )
      throw Error('Use same-origin assets')
    return u.href
  }
  const plan: RuntimePlan = {
    target: approved(target),
    disk: validateDisk(disk, local),
    assets: local(assets),
    cache,
  }
  if (!plan.assets.endsWith('/'))
    throw Error('Asset directory needs a trailing slash')
  const worker = new Worker(new URL('worker.mjs', plan.assets), {
    type: 'module',
  })
  const result = Promise.withResolvers<PreparedRuntime>()
  let expiresAt = 0,
    ended = false
  let timer = setTimeout(() => fail(Error('Standby startup timed out')), 180000)
  function release() {
    ended = true
    registry.delete(handle)
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    worker.onmessage = null
    worker.onmessageerror = null
    worker.onerror = null
  }
  function fail(error: unknown) {
    if (ended) return
    release()
    worker.terminate()
    result.reject(error)
  }
  function cancel() {
    fail(signal?.reason ?? Error('Runtime preparation cancelled'))
  }
  const handle: PreparedRuntime = Object.freeze({
    get available() {
      if (!ended && expiresAt && Date.now() >= expiresAt) handle.dispose()
      return !ended && !!expiresAt
    },
    get expiresAt() {
      return expiresAt
    },
    dispose() {
      fail(Error('Standby disposed'))
    },
  })
  worker.onmessage = ({ data }) => {
    if (ended) return
    if (!expiresAt && data && Object.keys(data).length === 1) {
      if (['assets', 'kernel', 'preload'].includes(data.reviewStep)) {
        try {
          onProgress?.(data.reviewStep)
        } catch {}
        return
      }
      if (data.prepared === true) {
        clearTimeout(timer)
        expiresAt = Date.now() + idleMs
        timer = setTimeout(handle.dispose, idleMs)
        registry.set(handle, (requested) => {
          if (!handle.available) throw Error('Prepared runtime unavailable')
          if (!samePlan(plan, requested))
            throw Error('Incompatible prepared runtime')
          release()
          return worker
        })
        result.resolve(handle)
        return
      }
    }
    fail(Error('Invalid standby reply'))
  }
  worker.onerror = worker.onmessageerror = () =>
    fail(Error('Standby worker failed'))
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    worker.postMessage({ method: 'prepareRuntime', payload: plan })
  } catch (error) {
    fail(error)
  }
  return result.promise
}
