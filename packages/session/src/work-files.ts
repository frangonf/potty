import { FsError, MemoryFs } from 'unkernel/web'
import type { FsFile, FsOpenFlags, FsSetAttr, KernelHandle } from 'unkernel/web'
import {
  MAX_WORK_BYTES,
  MAX_RECIPE_BYTES,
  recipeArgv,
  validateFiles,
  validatePaths,
} from '../../protocol/src/files.ts'
import type { WorkFile } from './guest.ts'

// MemoryFs allocates dense backing arrays even for sparse writes. Reject
// oversized offsets and truncation before the backing store can grow.
function checkSize(size = 0) {
  if (size > MAX_WORK_BYTES) throw new FsError('EFBIG')
}

export class WorkFiles extends MemoryFs {
  #handles = 0
  constructor(files: WorkFile[]) {
    super()
    validateFiles(files)
    for (const { path, bytes } of files) this.writeFile('/' + path, bytes)
  }
  // Count this small tree only when adding entries, so unlink, rename
  // and failed creates need no shadow bookkeeping.
  #room(path: string, regular: boolean) {
    if (this.exists(path)) throw new FsError('EEXIST')
    let entries = 0,
      files = 0
    const directories = ['/']
    for (const dir of directories) {
      for (const entry of this.readdir(dir)) {
        if (
          ++entries >= 512 ||
          (regular && entry.type === 'file' && ++files >= 64)
        )
          throw new FsError('ENOSPC')
        if (entry.type === 'dir') directories.push(dir + entry.name + '/')
      }
    }
  }
  // A file can be unlinked while a guest still holds its contents open.
  #handle(open: () => FsFile): FsFile {
    if (this.#handles >= 32) throw new FsError('EMFILE')
    const file = open()
    this.#handles++
    let closed = false
    return {
      ...file,
      write(offset, bytes) {
        checkSize(offset + bytes.length)
        return file.write!(offset, bytes)
      },
      setattr(attr) {
        checkSize(attr.size)
        return file.setattr!(attr)
      },
      close: () => {
        if (closed) return
        closed = true
        this.#handles--
        return file.close?.()
      },
    }
  }
  override mkdir(path: string, mode: number) {
    this.#room(path, false)
    super.mkdir(path, mode)
  }
  override symlink(path: string, target: string) {
    this.#room(path, false)
    super.symlink(path, target)
  }
  override create(path: string, mode: number) {
    this.#room(path, true)
    return this.#handle(() => super.create(path, mode))
  }
  override open(path: string, flags: FsOpenFlags) {
    return this.#handle(() => super.open(path, flags))
  }
  override setattr(path: string, attr: FsSetAttr) {
    checkSize(attr.size)
    super.setattr(path, attr)
  }
  select(paths: string[]): WorkFile[] {
    validatePaths(paths)
    // The worker is the sole owner. Synchronous MemoryFs operations cannot
    // interleave with guest writes or follow symbolic links on the guest.
    let remaining = MAX_WORK_BYTES
    return paths.map((path) => {
      const location = '/' + path
      const attr = this.stat(location)
      if (attr?.type !== 'file' || attr.nlink !== 1 || attr.size === undefined)
        throw Error('Expected a regular file in /work: ' + path)
      remaining -= attr.size
      if (remaining < 0) throw Error('Selection exceeds 1 MiB')
      return { path, bytes: this.readFile(location) }
    })
  }
}

export async function executeRecipe(
  vm: Pick<KernelHandle, 'exec'>,
  recipe: 'cmp' | 'sort' | 'filter',
) {
  const [file, ...args] = recipeArgv(recipe)
  const result = await vm
    .exec(file!, args, {
      cwd: '/work',
      env: { LC_ALL: 'C' },
      encoding: 'buffer',
      maxBuffer: MAX_RECIPE_BYTES,
      signal: AbortSignal.timeout(5000),
    })
    .catch((error) => {
      if (error.code === 'ECONNRESET' || error.code === 'ECONNABORTED')
        throw Error('Guest recipe lost connection')
      if (error.code === 'ETIMEDOUT' || error.code === 'ABORTED')
        throw Error('Guest recipe timed out')
      if (error.code === 'ENOBUFS') throw Error('Guest recipe output too large')
      throw Error('Guest recipe could not start')
    })
  if (result.signal !== null)
    throw Error('Guest recipe ended with signal ' + result.signal)
  if (result.exitCode === null) throw Error('Guest recipe lost its exit status')
  return { exitCode: result.exitCode, stdout: result.stdout }
}
