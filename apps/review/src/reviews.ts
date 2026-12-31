import {
  createEnvironment,
  inspectArtifact,
  readArtifact,
  loadReview,
  readReviewMetadata,
  type Environment,
  type ReviewDisk,
  type ReviewMetadata,
  type Artifact,
  type ReviewManifest,
  type ReviewStep,
  type PreparedRuntime,
} from '@potty/session/environment'

export type Config = {
  origin: string
  preview: string
  node: ReviewDisk
  fastapi?: ReviewDisk
  fastapi512?: ReviewDisk
  vite?: ReviewDisk
  local: boolean
  gateway: boolean
  /** This installation supports local files only, with no hosted store. */
  fileOnly?: boolean
  publicLayers?: boolean
  relay?: string
  review?: string
  base?: string
  examples?: {
    id: string
    name: string
    base?: string
    guide?: { title: string; text: string }
  }[]
}
/** Alternate read order for the same installed image. A manifest can
 * select a memory budget but cannot substitute a disk or asset URL. */
export function reviewDisk(
  config: Config,
  runtime: 'node' | 'fastapi' | 'vite',
  memoryMiB: number,
) {
  const base = config[runtime]
  const other = config.fastapi512
  if (
    runtime === 'fastapi' &&
    memoryMiB === 512 &&
    base &&
    other &&
    other.sha256 === base.sha256 &&
    other.url === base.url &&
    other.bytes === base.bytes
  )
    return other
  return base
}
export type LocalFile = {
  visibility: 'local'
  filename: string
  bytes: number
  digest: string
}
export type Source = (
  { id: string; metadata: ReviewMetadata } | { id?: never; metadata: LocalFile }
) & {
  artifact: Artifact
  manifest: ReviewManifest
  example?: NonNullable<Config['examples']>[number]
}
export type Selection = {
  source: Source
  base?: { id: string; metadata: ReviewMetadata }
  checkingBase?: boolean
  baseError?: string
}
export type Mode = 'review' | 'development'
export type Layout = 'app' | 'split' | 'terminal'
export type Run = {
  key: string
  kind: 'primary' | 'base' | 'fork' | 'linked'
  source: Source
  env: Environment
}
export const message = (error: unknown) =>
  error instanceof Error ? error.message : 'Review unavailable'
export const short = (value: string) => value.slice(0, 8)
export function deadline(source: Source) {
  const { metadata } = source
  return metadata.visibility === 'local' ? Infinity : metadata.expiresAt
}
export function hostedId(source: Source) {
  if (!source.id)
    throw Error('A published review is required for this connection.')
  return source.id
}
export const fingerprint = (review: Source['metadata']) =>
  short(review.visibility === 'local' ? review.digest : review.sha)
export const revision = (review: Source['metadata']) =>
  review.visibility === 'local'
    ? 'Local file · ' + review.filename + ' · ' + short(review.digest)
    : review.repository + ' #' + review.pr + ' · ' + short(review.sha)
export const roleName = (run: Run) =>
  ({ primary: 'Primary', base: 'Base', fork: 'Fork', linked: 'Second' })[
    run.kind
  ]
export const runIdentity = (run: Run) =>
  roleName(run) + ' · ' + revision(run.source.metadata)
export const size = (n: number) =>
  n >= 1048576
    ? (n / 1048576).toFixed(1) + ' MiB'
    : Math.ceil(n / 1024) + ' KiB'
export function displayOrigin(config: Config) {
  return config.preview.replace('{slot}', crypto.randomUUID())
}
export async function installation(signal: AbortSignal) {
  const res = await fetch('/config.json', {
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    signal,
  })
  if (!res.ok) throw Error('This review host is missing its configuration.')
  const config: Config = await res.json()
  if (
    config.origin !== location.origin ||
    !config.preview?.includes('{slot}') ||
    new URL(displayOrigin(config)).origin === location.origin
  )
    throw Error('This host needs a separate display site.')
  return config
}

export function link(id: string, base?: string, view?: Layout) {
  const url = new URL('/', location.origin)
  url.searchParams.set('review', id)
  if (base) url.searchParams.set('base', base)
  if (view) url.searchParams.set('view', view)
  return url.href
}
function checkedId(id: string) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error('Invalid review ID')
  return id
}
function layoutName(value: string | null): value is Layout {
  return value === 'app' || value === 'split' || value === 'terminal'
}
export function reviewLink(text: string) {
  const value = text.trim()
  if (/^[a-f0-9]{64}$/.test(value)) return { id: value, href: link(value) }
  const url = URL.parse(value)
  const id = url?.searchParams.get('review')
  if (
    !url ||
    url.origin !== location.origin ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    !id ||
    ['review', 'base', 'view'].some(
      (key) => url.searchParams.getAll(key).length > 1,
    ) ||
    !/^[a-f0-9]{64}$/.test(id)
  )
    throw Error(
      'Enter a review link from this Potty host or its full review ID.',
    )
  const base = url.searchParams.get('base')
  const view = url.searchParams.get('view')
  return {
    id,
    href: link(
      id,
      base ? checkedId(base) : undefined,
      layoutName(view) ? view : undefined,
    ),
  }
}

export async function localSource(
  config: Config,
  file: File,
  signal: AbortSignal,
): Promise<Source> {
  const artifact = await readArtifact(file, { signal })
  const manifest = inspectArtifact(artifact.bytes)
  if (!config[manifest.runtime])
    throw Error('This host does not have the ' + manifest.runtime + ' runtime.')
  const filename =
    file.name
      .split(/[\\/]/)
      .at(-1)
      ?.replace(/[\p{Cc}\p{Cf}]/gu, '')
      .trim()
      .slice(0, 120) || 'Review file'
  return {
    metadata: {
      visibility: 'local',
      bytes: artifact.bytes.length,
      digest: artifact.sha256,
      filename,
    },
    artifact,
    manifest,
  }
}

export async function read(
  config: Config,
  id: string,
  signal: AbortSignal,
): Promise<Source> {
  if (config.fileOnly) throw Error('Open a .potty file in this offline kit.')
  const { metadata, artifact } = await loadReview(checkedId(id), signal, {
    publicLayers: config.publicLayers,
  })
  const manifest = inspectArtifact(artifact.bytes)
  if (!config[manifest.runtime])
    throw Error('This host does not have the ' + manifest.runtime + ' runtime.')
  return {
    id,
    metadata,
    artifact,
    manifest,
    example: config.examples?.find((e) => e.id === id || e.base === id),
  }
}
export async function selection(
  config: Config,
  signal: AbortSignal,
  display: (value: Selection | null) => void,
) {
  if (config.fileOnly) return display(null)
  const params = new URLSearchParams(location.search)
  const id = params.get('review') ?? config.review
  if (!id) return display(null)
  const source = await read(config, id, signal)
  signal.throwIfAborted()
  const baseId =
    params.get('base') ?? config.examples?.find((e) => e.id === id)?.base
  if (!baseId || baseId === id) return display({ source })
  display({ source, checkingBase: true })
  try {
    const metadata = await readReviewMetadata(
      checkedId(baseId),
      AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    )
    signal.throwIfAborted()
    if (
      source.metadata.visibility === 'local' ||
      metadata.repository !== source.metadata.repository
    )
      throw Error('The base is from a different repository.')
    display({ source, base: { id: baseId, metadata } })
  } catch {
    if (!signal.aborted)
      display({
        source,
        baseError:
          'Base review unavailable. You can still run the selected review.',
      })
  }
}
export function prepare(
  config: Config,
  source: Source,
  mode: Mode,
  signal: AbortSignal,
  egress = false,
  onProgress?: (step: ReviewStep) => void,
  prepared?: PreparedRuntime,
) {
  const { artifact, manifest } = source
  if (deadline(source) <= Date.now())
    throw Error('This review has expired. Request a fresh build.')
  const disk = reviewDisk(
    config,
    mode === 'development' ? 'vite' : manifest.runtime,
    manifest.memoryMiB,
  )
  if (
    !disk ||
    (mode === 'development' &&
      (!manifest.development || manifest.runtime !== 'node'))
  )
    throw Error('The required runtime is unavailable on this host.')
  if (egress && (!config.gateway || !source.id))
    throw Error('This host has no outbound gateway.')
  return createEnvironment({
    artifact,
    disk,
    mode,
    startup: 'inspect',
    signal,
    egress,
    onProgress,
    prepared,
  })
}
export function layout(source: Source): Layout {
  const requested = new URLSearchParams(location.search).get('view')
  const mode =
    source.id && layoutName(requested)
      ? requested
      : source.manifest.preview.layout
  return mode === 'split' && matchMedia('(max-width: 760px)').matches
    ? 'app'
    : mode
}
export function expiry(source: Source, other?: Run) {
  const expiresAt = Math.min(
    Date.now() + 600000,
    deadline(source),
    other ? deadline(other.source) : Infinity,
  )
  if (expiresAt <= Date.now()) throw Error('The review has expired.')
  return expiresAt
}
