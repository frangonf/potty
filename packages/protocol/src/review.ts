// Portable CI output. No storage URLs, host commands, secrets or permissions.
// The unsigned inventory describes the bytes. Its digest comes from the
// trusted publisher, independently of the untrusted build.
import {
  isByteArray,
  validateFiles,
  validatePaths,
  type WorkFile,
} from './files.ts'

export const MAX_REVIEW_BYTES = 64 * 1024 * 1024
export const MAX_REVIEW_FILES = 4096
export const MAX_REVIEW_HEADER = 1024 * 1024
export type ReviewService = {
  argv: string[]
  port: number
  paths: string[]
  health?: string
  cwd: string
  dependsOn: string[]
  restart: 'never' | 'on-failure'
}
export type ReviewManifest = {
  version: 1
  runtime: 'node' | 'fastapi'
  memoryMiB: number
  network: 'offline'
  services: Record<string, ReviewService>
  preview: { service: string; layout: 'app' | 'split' | 'terminal' }
  development?: string
  editable: string[]
}
export type ReviewMetadata = {
  version: 1
  repository: string
  pr: number
  sha: string
  digest: string
  bytes: number
  expiresAt: number
  visibility: 'private' | 'public'
}

function record(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  )
}
function fields(
  value: unknown,
  keys: string[],
): asserts value is Record<string, unknown> {
  if (!record(value) || Object.keys(value).some((key) => !keys.includes(key)))
    throw Error('Unexpected review field')
}
function between(value: unknown, low: number, high: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= low &&
    value <= high
  )
}
export function reviewMetadata(
  value: unknown,
  now = Date.now(),
): ReviewMetadata {
  fields(value, [
    'version',
    'repository',
    'pr',
    'sha',
    'digest',
    'bytes',
    'expiresAt',
    'visibility',
  ])
  const { version, repository, pr, sha, digest, bytes, expiresAt, visibility } =
    value
  if (
    version !== 1 ||
    typeof repository !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[a-zA-Z0-9_.-]{1,100}$/.test(
      repository,
    ) ||
    /\/\.\.?$/.test(repository) ||
    !between(pr, 1, Number.MAX_SAFE_INTEGER) ||
    typeof sha !== 'string' ||
    !/^[a-f0-9]{40}$/.test(sha) ||
    typeof digest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(digest) ||
    !between(bytes, 1, MAX_REVIEW_BYTES) ||
    !between(expiresAt, 1, Number.MAX_SAFE_INTEGER) ||
    (visibility !== 'public' && visibility !== 'private')
  )
    throw Error('Invalid review metadata')
  if (expiresAt <= now) throw Error('This review has expired')
  return { version, repository, pr, sha, digest, bytes, expiresAt, visibility }
}
function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[a-z][a-z0-9-]{0,31}$/.test(value) &&
    !Object.hasOwn(Object.prototype, value)
  )
}
function path(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 240 &&
    value
      .split('/')
      .every(
        (part) =>
          /^[a-zA-Z0-9_@+-][a-zA-Z0-9_@+.-]{0,95}$/.test(part) &&
          !/^(?:__potty|id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:pem|p12|pfx|key))$/i.test(
            part,
          ),
      )
  )
}
function route(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (value === '/' || (value.startsWith('/') && path(value.slice(1))))
  )
}
function unique(
  items: unknown,
  max: number,
  test: (value: unknown) => boolean,
): items is string[] {
  return (
    Array.isArray(items) &&
    items.length <= max &&
    items.every(test) &&
    new Set(items).size === items.length
  )
}
function service(value: unknown): ReviewService {
  fields(value, [
    'argv',
    'port',
    'paths',
    'health',
    'cwd',
    'dependsOn',
    'restart',
  ])
  const {
    argv,
    port,
    paths,
    health,
    cwd = '.',
    dependsOn = [],
    restart = 'never',
  } = value
  if (
    !Array.isArray(argv) ||
    !between(argv.length, 1, 32) ||
    !argv.every(
      (arg) =>
        typeof arg === 'string' &&
        arg.length <= 1024 &&
        !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(arg),
    ) ||
    !route(argv[0]) ||
    argv[0] === '/' ||
    !between(port, 1024, 65535) ||
    !unique(paths, 16, route) ||
    !paths.length ||
    (health !== undefined && !route(health)) ||
    (cwd !== '.' && !path(cwd)) ||
    !unique(dependsOn, 7, validName) ||
    (restart !== 'never' && restart !== 'on-failure')
  )
    throw Error('Invalid review service')
  return {
    argv: argv.slice(),
    port,
    paths: paths.slice(),
    ...(health !== undefined && { health }),
    cwd,
    dependsOn: dependsOn.slice(),
    restart,
  }
}
export function serviceOrder(
  manifest: ReviewManifest,
  develop: boolean,
): string[] {
  const ordered: string[] = []
  const pending = new Set<string>()
  function visit(name: string) {
    if (ordered.includes(name)) return
    if (
      !Object.hasOwn(manifest.services, name) ||
      (!develop && manifest.development === name)
    )
      throw Error('Unavailable service dependency')
    if (pending.has(name)) throw Error('Circular service dependency')
    pending.add(name)
    for (const input of manifest.services[name]!.dependsOn) visit(input)
    pending.delete(name)
    ordered.push(name)
  }
  for (const name of Object.keys(manifest.services))
    if (develop || manifest.development !== name) visit(name)
  return ordered
}
export function reviewManifest(input: unknown): ReviewManifest {
  // Preserve the single-service branch CI directory as a build input.
  if (record(input) && !Object.hasOwn(input, 'version')) {
    fields(input, ['argv', 'port', 'backend'])
    const { argv, port, backend } = input
    input = {
      version: 1,
      runtime:
        Array.isArray(argv) && argv[0] === '/usr/local/bin/python3'
          ? 'fastapi'
          : 'node',
      services: { app: { argv, port, paths: backend } },
      preview: { service: 'app' },
    }
  }
  fields(input, [
    'version',
    'runtime',
    'memoryMiB',
    'services',
    'preview',
    'network',
    'editable',
    'development',
  ])
  const {
    version,
    runtime,
    memoryMiB = 384,
    network = 'offline',
    editable = [],
    development,
    preview,
  } = input
  fields(preview, ['service', 'layout'])
  const { service: target, layout = 'split' } = preview
  if (
    version !== 1 ||
    (runtime !== 'node' && runtime !== 'fastapi') ||
    !between(memoryMiB, 256, 1024) ||
    network !== 'offline' ||
    !record(input.services) ||
    !between(Object.keys(input.services).length, 1, 8) ||
    !validName(target) ||
    (layout !== 'app' && layout !== 'split' && layout !== 'terminal') ||
    (development !== undefined && !validName(development))
  )
    throw Error('Invalid review configuration')
  validatePaths(editable)
  const services: Record<string, ReviewService> = {}
  const ports = new Set<number>()
  const paths = new Set<string>()
  for (const [name, value] of Object.entries(input.services)) {
    if (!validName(name)) throw Error('Invalid service name')
    const entry = service(value)
    if (ports.has(entry.port)) throw Error('Duplicate service port')
    ports.add(entry.port)
    if (name !== development) {
      for (const path of entry.paths) {
        if (paths.has(path)) throw Error('Duplicate service route')
        paths.add(path)
      }
    }
    services[name] = entry
  }
  if (
    !Object.hasOwn(services, target) ||
    target === development ||
    (development !== undefined && !Object.hasOwn(services, development))
  )
    throw Error('Unknown preview or development service')
  const result: ReviewManifest = {
    version,
    runtime,
    memoryMiB,
    network,
    services,
    preview: { service: target, layout },
    ...(development !== undefined && { development }),
    editable: editable.slice(),
  }
  serviceOrder(result, false)
  serviceOrder(result, true)
  return result
}

// Length-prefixed canonical UTF-8 header, followed by raw regular file
// contents. No archive extraction, variable offsets, compression or links.
const magic = new TextEncoder().encode('POTTY01\n')
const prefix = magic.length + 4
function inventory(
  files: unknown,
): asserts files is { path: string; size: number }[] {
  if (!Array.isArray(files) || !between(files.length, 1, MAX_REVIEW_FILES))
    throw Error('Invalid review file count')
  const seen = new Set<string>()
  let previous = ''
  for (const file of files) {
    fields(file, ['path', 'size'])
    const name = file.path
    if (
      !path(name) ||
      !/^(dist|server)\//.test(name) ||
      name <= previous ||
      !between(file.size, 0, MAX_REVIEW_BYTES)
    )
      throw Error('Invalid review file')
    for (let i = name.indexOf('/'); i >= 0; i = name.indexOf('/', i + 1))
      if (seen.has(name.slice(0, i))) throw Error('Overlapping review path')
    seen.add(name)
    previous = name
  }
  if (
    !seen.has('dist/index.html') ||
    ![...seen].some((name) => name.startsWith('server/'))
  )
    throw Error('Missing compiled application or server')
}
function checkEditable(manifest: ReviewManifest, files: WorkFile[]) {
  const byName = new Map(files.map((file) => [file.path, file.bytes]))
  const editable = manifest.editable.map((path) => {
    const bytes = byName.get('server/' + path)
    if (!bytes) throw Error('Missing editable file')
    return { path, bytes }
  })
  validateFiles(editable)
}

export function encodeReview(
  settings: unknown,
  entries: WorkFile[],
): Uint8Array<ArrayBuffer> {
  const manifest = reviewManifest(settings)
  const files = entries.map(({ path, bytes }) => ({
    path,
    size: bytes.byteLength,
  }))
  inventory(files)
  checkEditable(manifest, entries)
  const header = new TextEncoder().encode(JSON.stringify({ manifest, files }))
  const length =
    prefix + header.length + files.reduce((sum, file) => sum + file.size, 0)
  if (header.length > MAX_REVIEW_HEADER || length > MAX_REVIEW_BYTES)
    throw Error('Review artifact exceeds limits')
  const output = new Uint8Array(length)
  output.set(magic)
  new DataView(output.buffer).setUint32(magic.length, header.length)
  output.set(header, prefix)
  let offset = prefix + header.length
  for (const entry of entries) {
    output.set(entry.bytes, offset)
    offset += entry.bytes.length
  }
  return output
}

export function parseReview(bytes: Uint8Array): {
  manifest: ReviewManifest
  files: WorkFile[]
} {
  if (
    !isByteArray(bytes) ||
    bytes.length < prefix ||
    bytes.length > MAX_REVIEW_BYTES ||
    !magic.every((byte, i) => bytes[i] === byte)
  )
    throw Error('Invalid review artifact')
  const length = new DataView(
    bytes.buffer,
    bytes.byteOffset + magic.length,
    4,
  ).getUint32(0)
  if (length > MAX_REVIEW_HEADER || length + prefix > bytes.length)
    throw Error('Invalid review header')
  const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    bytes.subarray(prefix, prefix + length),
  )
  const header: unknown = JSON.parse(raw)
  fields(header, ['manifest', 'files'])
  const manifest = reviewManifest(header.manifest)
  inventory(header.files)
  const entries = header.files.map(({ path, size }) => ({ path, size }))
  if (raw !== JSON.stringify({ manifest, files: entries }))
    throw Error('Noncanonical review header')
  let offset = prefix + length
  const files = entries.map(({ path, size }) => {
    if (size > bytes.length - offset) throw Error('Truncated review file')
    const start = offset
    offset += size
    return { path, bytes: bytes.subarray(start, offset) }
  })
  if (offset !== bytes.length) throw Error('Unexpected data after review')
  checkEditable(manifest, files)
  return { manifest, files }
}
