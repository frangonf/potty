// Linux host only. No path supplied by a terminal is ever resolved in the
// host namespace. The caller mounts these empty directories for exactly one
// offline app. Ordinary shells, SSH, gateways and guest workers never opt in.
import {
  closeSync,
  constants as fs,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  unlinkSync,
  type Stats,
} from 'node:fs'
import { GraphicsError, type ImageSource } from './kitty.ts'
import { MAX_TRANSFER_BYTES } from './pixels.ts'

const prefix = '/tmp/potty-images/'
const denied = () => new GraphicsError('EACCES')
function matches(a: Stats, b: Stats) {
  return a.dev === b.dev && a.ino === b.ino
}

function path(medium: string, name: Uint8Array) {
  if (name.length > 512 || name.some((c) => c < 32 || c > 126)) throw denied()
  const file = String.fromCharCode(...name)
  if (medium === 's') {
    if (!/^\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,254}$/.test(file)) throw denied()
    return ['shared', file.slice(1)]
  }
  if ((medium !== 't' && medium !== 'f') || !file.startsWith(prefix))
    throw denied()
  const parts = file.slice(prefix.length).split('/')
  if (
    parts.length > 4 ||
    parts.some((part) => !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,254}$/.test(part)) ||
    (medium === 't' && !file.includes('tty-graphics-protocol'))
  )
    throw denied()
  return ['files', ...parts]
}

function read(
  directory: number,
  parts: string[],
  offset: number,
  size: number,
  oneShot: boolean,
) {
  const handles: number[] = []
  try {
    // Resolve each component from a pinned directory, forbidding symlinks
    // including the last component. Never block on a FIFO or device.
    const leaf = parts.pop()!
    for (const part of parts) {
      directory = openSync(
        '/proc/self/fd/' + directory + '/' + part,
        fs.O_RDONLY | fs.O_DIRECTORY | fs.O_NOFOLLOW,
      )
      handles.push(directory)
    }
    const file = '/proc/self/fd/' + directory + '/' + leaf
    const before = lstatSync(file)
    if (
      !before.isFile() ||
      before.nlink !== 1 ||
      before.uid !== process.getuid!() ||
      before.mode & 0o022 ||
      before.size > MAX_TRANSFER_BYTES
    )
      throw denied()
    const fd = openSync(file, fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK)
    handles.push(fd)
    const stat = fstatSync(fd)
    const length = size || stat.size - offset
    if (
      !matches(stat, before) ||
      stat.nlink !== 1 ||
      stat.size !== before.size ||
      length < 1 ||
      offset + length > stat.size
    )
      throw denied()
    const bytes = Buffer.alloc(length)
    for (let i = 0; i < length;) {
      const count = readSync(fd, bytes, i, length - i, offset + i)
      if (!count) throw denied()
      i += count
    }
    if (oneShot) {
      if (!matches(stat, lstatSync(file))) throw denied()
      unlinkSync(file)
    }
    return bytes
  } finally {
    for (const fd of handles) closeSync(fd)
  }
}

export function openImageExchange() {
  if (process.platform !== 'linux')
    throw Error('Isolated image transfer requires Linux')
  const root = mkdtempSync('/dev/shm/potty-images-')
  const files = root + '/files',
    sharedMemory = root + '/shared'
  let directory: number | undefined
  try {
    directory = openSync(root, fs.O_RDONLY | fs.O_DIRECTORY | fs.O_NOFOLLOW)
    mkdirSync(files, { mode: 0o700 })
    mkdirSync(sharedMemory, { mode: 0o700 })
  } catch (error) {
    if (directory !== undefined) closeSync(directory)
    rmSync(root, { recursive: true, force: true })
    throw error
  }
  const receive: ImageSource = (medium, name, offset, size) => {
    if (directory === undefined) throw denied()
    try {
      return read(directory, path(medium, name), offset, size, medium !== 'f')
    } catch {
      throw denied()
    }
  }
  return {
    files,
    sharedMemory,
    receive,
    dispose() {
      if (directory === undefined) return
      const fd = directory
      directory = undefined
      try {
        if (!matches(fstatSync(fd), lstatSync(root))) throw denied()
        rmSync(root, { recursive: true, force: true })
      } finally {
        closeSync(fd)
      }
    },
  }
}
