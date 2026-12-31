// Trusted public publisher only. The operator chooses the directory,
// repository and expiry policy independently of the untrusted build.
import { hash } from 'node:crypto'
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  opendirSync,
  readSync,
  realpathSync,
  rmdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { reviewMetadata } from '../../packaging/review.mjs'
import { buildReviewLayer } from '../../packaging/review-layer.mjs'
import { publishBuilds } from './github.ts'
import {
  MAX_BYTES,
  installReviewObject,
  prepareReview,
  publishReview,
  removeReview,
  REPOSITORY,
  trustedOrigin,
} from './store.ts'

type Metadata = ReturnType<typeof reviewMetadata>
export interface PublicReview {
  readonly id: string
  readonly metadata: Readonly<Metadata>
  readonly bytes: Uint8Array
  readonly json: Uint8Array
}
/** Install the binary first, then its metadata. Replays must be byte-identical. */
export interface StaticProvider {
  publish(review: PublicReview): void | Promise<void>
}
interface Stage {
  directory: string
  repository: string
  id: string
}
const marker = '.potty-public-v1'
const maxEntries = 8192
const hex = /^[0-9a-f]{64}$/
const digest = (bytes: Uint8Array) => hash('sha256', bytes)

function directoryPath(path: string) {
  const resolved = resolve(path)
  const info = lstatSync(path)
  if (
    resolved !== realpathSync(path) ||
    !info.isDirectory() ||
    info.uid !== process.getuid?.() ||
    info.mode & 0o022
  )
    throw Error(
      'Expected an operator-owned directory without links or other writers',
    )
  return resolved
}
function* names(directory: string, limit: number) {
  const dir = opendirSync(directory)
  try {
    for (let i = 0; ; i++) {
      const entry = dir.readSync()
      if (!entry) break
      if (i >= limit) throw Error('Too many files in the review directory')
      yield entry.name
    }
  } finally {
    dir.closeSync()
  }
}

// Validate the open descriptor too. Never follow a link, wait on a FIFO,
// or read a file past its approved length, even if a writer appends data.
function regular(path: string, limit: number, expose?: Uint8Array) {
  const before = lstatSync(path)
  if (!before.isFile()) throw Error('Expected a regular object')
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const info = fstatSync(fd)
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.uid !== process.getuid?.() ||
      info.mode & 0o022 ||
      info.dev !== before.dev ||
      info.ino !== before.ino ||
      info.size > limit
    )
      throw Error('Unsafe or oversized review object')
    const data = Buffer.alloc(info.size)
    let offset = 0
    while (offset < data.length) {
      const read = readSync(fd, data, offset, data.length - offset, null)
      if (!read) throw Error('Truncated review object')
      offset += read
    }
    const after = fstatSync(fd)
    if (
      after.nlink !== 1 ||
      after.size !== info.size ||
      after.mtimeMs !== info.mtimeMs
    )
      throw Error('Review changed during verification')
    if (expose) {
      if (!data.equals(expose)) throw Error('Unexpected public content')
      if ((after.mode & 0o7777) !== 0o444) fchmodSync(fd, 0o444)
    }
    return data
  } finally {
    closeSync(fd)
  }
}

function metadataAt(directory: string, id: string, now: number) {
  if (!hex.test(id)) throw Error('Expected a review ID')
  const json = regular(join(directory, id + '.json'), 2048)
  const metadata = reviewMetadata(JSON.parse(json.toString('utf8')), now)
  if (
    metadata.visibility !== 'public' ||
    digest(json) !== id ||
    !json.equals(Buffer.from(JSON.stringify(metadata)))
  )
    throw Error('Expected canonical public metadata')
  return { metadata, json }
}

export async function publishStagedReview(
  { directory, id, repository }: Stage,
  provider: StaticProvider,
) {
  const root = directoryPath(directory)
  const entries = [...names(root, 2)]
  if (
    !entries.includes(id + '.json') ||
    !entries.includes(id + '.bin') ||
    !REPOSITORY.test(repository)
  )
    throw Error('Expected one staged review pair')
  const { metadata, json } = metadataAt(root, id, Date.now())
  if (metadata.repository !== repository) throw Error('Wrong staged repository')
  const bytes = regular(join(root, id + '.bin'), metadata.bytes)
  // Rebuild the immutable identity from the binary and the exact revision.
  // This includes full inventory validation without executing project code.
  if (prepareReview(bytes, metadata).id !== id)
    throw Error('Staged content changed')
  await provider.publish({ metadata: Object.freeze(metadata), id, bytes, json })
  return id
}

function identity(repository: string) {
  if (!REPOSITORY.test(repository)) throw Error('Expected an owner/repository')
  return Buffer.from('public ' + repository + '\n')
}

export function initializeStatic(directory: string, repository: string) {
  const root = directoryPath(directory)
  if ([...names(root, 1)].length)
    throw Error('Expected an empty public directory')
  writeFileSync(join(root, marker), identity(repository), {
    flag: 'wx',
    mode: 0o600,
  })
}

export function staticDirectory(
  directory: string,
  repository: string,
  { publicLayers = false } = {},
) {
  const expected = identity(repository)
  function write<T>(operation: (root: string) => T) {
    const root = directoryPath(directory)
    if (!regular(join(root, marker), 256).equals(expected))
      throw Error('Wrong public directory')
    const lock = join(root, '.potty-writer')
    mkdirSync(lock, { mode: 0o700 })
    try {
      return operation(root)
    } finally {
      rmdirSync(lock)
    }
  }
  return {
    publish({ id, metadata, bytes, json }: PublicReview) {
      if (
        metadata.visibility !== 'public' ||
        metadata.repository !== repository ||
        bytes.byteLength > MAX_BYTES ||
        json.byteLength > 2048 ||
        !hex.test(id) ||
        digest(json) !== id ||
        !Buffer.from(json).equals(Buffer.from(JSON.stringify(metadata)))
      )
        throw Error('Wrong public identity')
      write((root) => {
        const prefix = join(root, id)
        const entries = [...names(root, maxEntries)]
        const layer =
          publicLayers === true
            ? buildReviewLayer(id, metadata, bytes)
            : undefined
        const objects: [string, Uint8Array][] = [
          ['.json', json],
          ['.bin', bytes],
        ]
        if (layer) objects.push(['.layers', layer])
        const needed = objects.filter(
          ([ext]) => !entries.includes(id + ext),
        ).length
        if (entries.length + needed > maxEntries)
          throw Error('Public store full')
        // Detect collisions in all objects before adding the first file.
        for (const [suffix, body] of objects) {
          if (
            entries.includes(id + suffix) &&
            !regular(prefix + suffix, body.length).equals(body)
          )
            throw Error('Refusing to replace different public content')
        }
        // Reuse the store's exclusive links and metadata-last commit. The
        // unprivileged static reader gets read access in the same order.
        publishReview(root, bytes, metadata, id)
        regular(prefix + '.bin', bytes.length, bytes)
        if (layer) {
          installReviewObject(prefix + '.layers', layer)
          regular(prefix + '.layers', layer.length, layer)
        }
        regular(prefix + '.json', json.length, json)
      })
    },
    expire(limit = 32) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 32)
        throw Error('Expected an expiry batch of 1–32')
      return write((root) => {
        const now = Date.now()
        let removed = 0,
          skipped = 0,
          more = false,
          budget = 2 * MAX_BYTES
        // Snapshot names before unlinking, including the directory cap.
        const entries = new Set(names(root, maxEntries))
        for (const name of entries) {
          const id = /^([a-f0-9]{64})\.json$/.exec(name)?.[1]
          if (!id) continue
          let metadata: Metadata
          const index = id + '.layers'
          try {
            metadata = metadataAt(root, id, 0).metadata
            if (metadata.repository !== repository) {
              skipped++
              continue
            }
            if (metadata.expiresAt > now) continue
            if (removed >= limit || metadata.bytes > budget) {
              more = true
              break
            }
            budget -= metadata.bytes
            const bytes = regular(join(root, id + '.bin'), metadata.bytes)
            if (
              bytes.length !== metadata.bytes ||
              digest(bytes) !== metadata.digest
            )
              throw Error('Changed binary')
            if (entries.has(index)) {
              const layer = buildReviewLayer(id, metadata, bytes, 0)
              if (
                !layer ||
                !regular(join(root, index), layer.length).equals(layer)
              )
                throw Error('Changed layer')
            }
          } catch {
            skipped++
            continue
          }
          removeReview(root, id, repository, metadata.pr)
          if (entries.has(index)) unlinkSync(join(root, index))
          removed++
        }
        return { removed, skipped, more }
      })
    },
  }
}

interface Build {
  repository: string
  origin: string
  token: string
  runId: string
  lifetimeHours: number
  runtimes?: string
}
/** Local alternative to invoking the stage and confirm action steps. */
export async function publishStaticBuild(
  { repository, origin, token, runId, lifetimeHours, runtimes }: Build,
  provider: StaticProvider,
  send: (url: string, options: RequestInit) => Promise<Response> = fetch,
) {
  trustedOrigin(origin)
  const settings = { repository, origin, token, lifetimeHours, runtimes }
  const directory = mkdtempSync(join(realpathSync(tmpdir()), 'potty-public-'))
  try {
    const [stage] = await publishBuilds({ ...settings, directory }, runId, send)
    if (!stage) throw Error('Missing staged run')
    if (stage.status === 'stale') return stage
    if (stage.status === 'staged' && stage.id) {
      await publishStagedReview(
        { directory, id: stage.id, repository },
        provider,
      )
    } else if (stage.status !== 'failed') {
      throw Error('Unexpected public stage')
    }
    const [result] = await publishBuilds(
      {
        ...settings,
        confirm: true,
        expectedAttempt: stage.attempt,
        stagedId: stage.id,
      },
      runId,
      send,
    )
    if (!result) throw Error('Missing publication result')
    return result
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const [, , command, directory, repository, ...args] = process.argv
  try {
    if (
      !directory ||
      !repository ||
      process.env.POTTY_PUBLISH_KEY ||
      process.env.POTTY_READ_KEY
    )
      throw Error()
    const provider = staticDirectory(directory, repository, {
      publicLayers: process.env.POTTY_PUBLIC_LAYERS === '1',
    })
    if (command === 'init' && !args.length)
      initializeStatic(directory, repository)
    else if (command === 'deploy' && args.length === 2) {
      const id = await publishStagedReview(
        { directory: args[0]!, id: args[1]!, repository },
        provider,
      )
      console.log(id)
    } else if (command === 'expire' && !args.length)
      console.log(JSON.stringify(provider.expire()))
    else if (
      command === 'publish' &&
      args.length === 3 &&
      process.env.POTTY_GITHUB_TOKEN
    ) {
      const result = await publishStaticBuild(
        {
          repository,
          origin: args[0]!,
          runId: args[1]!,
          lifetimeHours: Number(args[2]),
          runtimes: process.env.POTTY_REVIEW_RUNTIMES,
          token: process.env.POTTY_GITHUB_TOKEN,
        },
        provider,
      )
      console.log(JSON.stringify(result))
    } else throw Error()
  } catch {
    throw Error(
      'Public review operation failed. Check the trusted inputs, store and stage/confirm status.',
    )
  }
}
