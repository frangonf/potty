// The review never supplies the destination, lifetime, repository or revision.
import { hash, randomUUID } from 'node:crypto'
import {
  closeSync,
  linkSync,
  lstatSync,
  mkdirSync,
  opendirSync,
  openSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { opendir } from 'node:fs/promises'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { regular } from '../../packages/session/src/node/review.mjs'
import {
  inspectReview,
  reviewMetadata,
  MAX_REVIEW_BYTES,
} from '../../packaging/review.mjs'

export const MAX_BYTES = MAX_REVIEW_BYTES
const DAY = 86_400_000
export const REPOSITORY =
  /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/(?!\.{1,2}$)[a-zA-Z0-9_.-]{1,100}$/
export const SHA = /^[a-f0-9]{40}$/
const digest = (data: Uint8Array) => hash('sha256', data)

type Metadata = ReturnType<typeof reviewMetadata>
type Revision = Omit<Metadata, 'version' | 'bytes' | 'digest'>

export function trustedOrigin(origin: string) {
  const url = new URL(origin)
  if (
    url.protocol !== 'https:' ||
    url.origin !== origin ||
    !/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(origin)
  )
    throw Error('Expected HTTPS review origin without credentials or path')
  return origin
}

export function prepareReview(
  bytes: Uint8Array,
  { repository, pr, sha, expiresAt, visibility }: Revision,
  now = Date.now(),
) {
  if (bytes.length > MAX_BYTES || expiresAt <= now || expiresAt > now + 7 * DAY)
    throw Error('Review size or lifetime exceeds limit')
  const metadata = reviewMetadata(
    {
      version: 1,
      repository,
      pr,
      sha,
      digest: digest(bytes),
      bytes: bytes.length,
      expiresAt,
      visibility,
    },
    now,
  )
  const { runtime, services } = inspectReview(bytes)
  const id = digest(Buffer.from(JSON.stringify(metadata)))
  return { id, metadata, runtime, services }
}

function load(path: string, limit: number) {
  const bytes = regular(path, limit)
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function checkDirectory(directory: string) {
  if (!lstatSync(directory).isDirectory())
    throw Error('Expected review directory')
}

// Publish a complete file with no replacement. Retries must match byte for byte.
export function installReviewObject(path: string, data: Uint8Array) {
  const temp = path + '.' + randomUUID()
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, data)
    } finally {
      closeSync(fd)
    }
    try {
      linkSync(temp, path)
      return true
    } catch (error) {
      if (error.code !== 'EEXIST' || !load(path, data.length).equals(data))
        throw error
      return false
    }
  } finally {
    unlinkSync(temp)
  }
}

export function publishReview(
  directory: string,
  bytes: Uint8Array,
  revision: Revision,
  expectedId?: string,
) {
  const review = prepareReview(bytes, revision)
  if (expectedId !== undefined && review.id !== expectedId)
    throw Error('Review ID mismatch')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  checkDirectory(directory)
  const path = join(directory, review.id)
  // One writer per store. A failed commit may roll back its own new
  // binary only. A matching file from an earlier attempt belongs to it.
  const created = installReviewObject(path + '.bin', bytes)
  try {
    installReviewObject(
      path + '.json',
      Buffer.from(JSON.stringify(review.metadata)),
    )
  } catch (error) {
    if (created) unlinkSync(path + '.bin')
    throw error
  }
  return review
}

function metadataAt(directory: string, id: string): Metadata {
  if (!/^[a-f0-9]{64}$/.test(id)) throw Error('Invalid review ID')
  const text = load(join(directory, id + '.json'), 2048)
  if (digest(text) !== id) throw Error('Metadata changed')
  return reviewMetadata(JSON.parse(text.toString('utf8')), 0)
}

function attached(path: string, metadata: Metadata) {
  const file = lstatSync(path, { throwIfNoEntry: false })
  if (!file) return false
  if (!file.isFile() || file.nlink !== 1 || file.size !== metadata.bytes)
    throw Error('Invalid review binary')
  return true
}

function verifiedBinary(path: string, metadata: Metadata) {
  const bytes = load(path, metadata.bytes)
  if (bytes.length !== metadata.bytes || digest(bytes) !== metadata.digest)
    throw Error('Review changed')
  return bytes
}

export function readPrivate(
  directory: string,
  repository: string,
  id: string,
  format: string,
  now: number,
) {
  checkDirectory(directory)
  const metadata = metadataAt(directory, id)
  if (
    metadata.visibility !== 'private' ||
    metadata.repository !== repository ||
    metadata.expiresAt <= now
  )
    throw Error('Unavailable')
  const path = join(directory, id + '.bin')
  if (format !== 'json') return verifiedBinary(path, metadata)
  // The gateway also reads this metadata. A pending removal must no
  // longer authorize access once the binary is gone.
  if (!attached(path, metadata)) throw Error('Unavailable')
  return Buffer.from(JSON.stringify(metadata))
}

function removePair(directory: string, id: string, metadata: Metadata) {
  const binary = join(directory, id + '.bin')
  if (attached(binary, metadata)) {
    // The static provider verifies its public objects under its own lock.
    if (metadata.visibility === 'private') verifiedBinary(binary, metadata)
    unlinkSync(binary)
  }
  // Keep the receipt on a failed unlink, including on interrupted retries.
  unlinkSync(join(directory, id + '.json'))
}

export function removeReview(
  directory: string,
  id: string,
  repository: string,
  pr: number,
  visibility?: Metadata['visibility'],
) {
  checkDirectory(directory)
  let metadata
  try {
    metadata = metadataAt(directory, id)
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  if (
    metadata.repository !== repository ||
    metadata.pr !== pr ||
    (visibility !== undefined && visibility !== metadata.visibility)
  )
    return false
  removePair(directory, id, metadata)
  return true
}

function removeExpired(
  directory: string,
  name: string,
  now: number,
  repository?: string,
) {
  const id = /^([a-f0-9]{64})\.json$/.exec(name)?.[1]
  if (!id) return false
  const metadata = metadataAt(directory, id)
  if (
    repository !== undefined &&
    (metadata.repository !== repository || metadata.visibility !== 'private')
  )
    return false
  if (metadata.expiresAt > now) return false
  removePair(directory, id, metadata)
  return true
}

export function cleanupReviews(directory: string, now = Date.now()) {
  checkDirectory(directory)
  let removed = 0
  for (const name of readdirSync(directory)) {
    try {
      if (removeExpired(directory, name, now)) removed++
    } catch {
      continue
    }
  }
  return removed
}

export async function sweepPrivate(
  directory: string,
  repository: string,
  now = Date.now(),
) {
  let removed = 0,
    errors = 0
  try {
    if (!REPOSITORY.test(repository)) throw Error('Invalid repository')
    checkDirectory(directory)
    const dir = await opendir(directory, { bufferSize: 32 })
    for await (const entry of dir) {
      try {
        if (!removeExpired(directory, entry.name, now, repository)) continue
        removed++
      } catch {
        errors++
      }
      // Fully verify and unlink each pair synchronously under the single
      // writer. Let requests proceed before examining another binary.
      await setImmediate()
    }
  } catch {
    // An unavailable volume cannot be treated as an empty store.
    errors++
  }
  return { removed, errors }
}

// Inspect the names and bounded metadata only. Never infer ownership of
// an orphan, clean unknown files, or print operator paths and file content.
export function inspectPrivate(
  directory: string,
  repository: string,
  limit = 8192,
) {
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 8192 ||
    !REPOSITORY.test(repository) ||
    realpathSync(directory) !== directory
  )
    throw Error('Expected a bounded inspection of a canonical private store')
  const report = {
    scanned: 0,
    truncated: false,
    orphanBinaries: 0,
    missingBinaries: 0,
    temporary: 0,
    invalid: 0,
    samples: [] as { file: string; issue: string }[],
  }
  function note(
    file: string,
    issue: 'orphanBinaries' | 'missingBinaries' | 'temporary' | 'invalid',
  ) {
    report[issue]++
    if (report.samples.length < 32) report.samples.push({ file, issue })
  }
  const dir = opendirSync(directory)
  try {
    for (let entry; (entry = dir.readSync());) {
      if (report.scanned === limit) {
        report.truncated = true
        break
      }
      report.scanned++
      const file = entry.name
      const match =
        /^([a-f0-9]{64})\.(bin|json)(\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})?$/.exec(
          file,
        )
      if (!match) continue
      const id = match[1]!
      try {
        if (match[3]) note(file, 'temporary')
        else if (match[2] === 'bin') {
          if (
            !lstatSync(join(directory, id + '.json'), { throwIfNoEntry: false })
          )
            note(file, 'orphanBinaries')
        } else {
          const metadata = metadataAt(directory, id)
          if (
            metadata.repository === repository &&
            metadata.visibility === 'private' &&
            !attached(join(directory, id + '.bin'), metadata)
          )
            note(file, 'missingBinaries')
        }
      } catch {
        note(file, 'invalid')
      }
    }
  } finally {
    dir.closeSync()
  }
  return report
}

if (import.meta.main) {
  const [, , command, directory, ...extra] = process.argv
  if (command === 'inspect' && directory && extra.length === 1 && extra[0]) {
    try {
      console.log(JSON.stringify(inspectPrivate(directory, extra[0])))
    } catch {
      throw Error(
        'Cannot inspect private review store. Check path and repository.',
      )
    }
  } else if (command === 'expire' && directory && !extra.length)
    console.log('Expired reviews', cleanupReviews(directory))
  else
    throw Error(
      'Usage: node services/reviews/store.ts inspect <directory> <owner/repo> | expire <directory>',
    )
}
