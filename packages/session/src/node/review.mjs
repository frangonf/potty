// Intentionally independent of the application builder and node_modules.
// Run pack in the unprivileged build. The publisher only inspects the result.
import {
  readSync,
  opendirSync,
  lstatSync,
  openSync,
  closeSync,
  fstatSync,
  constants,
} from 'node:fs'
import { join } from 'node:path'
import {
  encodeReview,
  parseReview,
  MAX_REVIEW_BYTES,
  MAX_REVIEW_FILES,
} from '../../../protocol/src/review.ts'
export {
  reviewMetadata,
  MAX_REVIEW_BYTES,
} from '../../../protocol/src/review.ts'

export function regular(file, remaining) {
  if (
    !Number.isSafeInteger(remaining) ||
    remaining < 0 ||
    remaining > MAX_REVIEW_BYTES
  )
    throw Error('Invalid file size limit')
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > remaining)
    throw Error('Expected a bounded regular file without links')
  const fd = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const current = fstatSync(fd)
    if (
      !current.isFile() ||
      current.ino !== stat.ino ||
      current.dev !== stat.dev ||
      current.size !== stat.size ||
      current.nlink !== 1
    )
      throw Error('Build output changed')
    // Cap reads at the size we verified, even if a writer appends data.
    const bytes = Buffer.alloc(current.size)
    let offset = 0
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null)
      if (!n) throw Error('Build output changed')
      offset += n
    }
    const after = fstatSync(fd)
    if (
      after.size !== current.size ||
      after.nlink !== 1 ||
      after.mtimeMs !== current.mtimeMs ||
      after.ctimeMs !== current.ctimeMs
    )
      throw Error('Build output changed')
    return bytes
  } finally {
    closeSync(fd)
  }
}

export function packReview(directory) {
  if (!lstatSync(directory).isDirectory())
    throw Error('Expected a CI output directory')
  const settings = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(
      regular(join(directory, 'app.json'), 65536),
    ),
  )
  const files = []
  let remaining = MAX_REVIEW_BYTES
  let entries = 0
  function visit(path) {
    if (!lstatSync(join(directory, path)).isDirectory() || path.length > 240)
      throw Error('Expected a regular directory')
    const entriesDir = opendirSync(join(directory, path))
    try {
      for (let entry; (entry = entriesDir.readSync());) {
        if (++entries > 2 * MAX_REVIEW_FILES)
          throw Error('Too many files in review')
        const child = path + '/' + entry.name
        if (entry.isDirectory()) visit(child)
        else {
          if (files.length >= MAX_REVIEW_FILES)
            throw Error('Too many files in review')
          const bytes = regular(join(directory, child), remaining)
          remaining -= bytes.length
          files.push({ path: child, bytes })
        }
      }
    } finally {
      entriesDir.closeSync()
    }
  }
  visit('dist')
  visit('server')
  return encodeReview(
    settings,
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  )
}

export function inspectReview(bytes) {
  const { manifest } = parseReview(bytes)
  return {
    version: manifest.version,
    runtime: manifest.runtime,
    services: Object.keys(manifest.services),
  }
}
