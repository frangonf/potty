import type { FramebufferOptions, DisplaySize } from './framebuffer.ts'
import { hex, validateDisk } from './review-disk.ts'

export function displaySize({ width, height }: DisplaySize) {
  if (
    ![width, height].every(
      (n) => Number.isSafeInteger(n) && n >= 64 && n <= 2048,
    ) ||
    width * height > 1920 * 1080
  )
    throw Error('Unsupported guest display dimensions')
  return { width, height }
}
export function coordinates(x: number, y: number) {
  if (![x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1))
    throw Error('Expected normalized pointer coordinates')
}
export function displayOptions(
  {
    kernel = './unkernel.wasm',
    file,
    disk,
    size,
    argv,
    memoryMiB = 128,
    signal,
    ...extra
  }: FramebufferOptions,
  source: string,
) {
  function local(value: string) {
    const url = new URL(value, source)
    if (
      typeof value !== 'string' ||
      !value ||
      !['https:', 'http:'].includes(url.protocol) ||
      url.origin !== new URL(source).origin ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw Error('Expected a same-origin graphics asset')
    return url.href
  }
  if (
    Object.keys(extra).length ||
    !Number.isInteger(memoryMiB) ||
    memoryMiB < 128 ||
    memoryMiB > 1024 ||
    !Array.isArray(argv) ||
    !argv.length ||
    argv.length > 64 ||
    !argv.every(
      (s) => typeof s === 'string' && s.length <= 4096 && !s.includes('\0'),
    ) ||
    !argv[0]!.startsWith('/') ||
    (file !== undefined &&
      (!file ||
        !hex(file.sha256) ||
        typeof file.name !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/.test(file.name) ||
        (file.executable !== undefined &&
          typeof file.executable !== 'boolean'))) ||
    disk?.template !== undefined
  )
    throw Error('Invalid offline graphics settings')
  return {
    kernel: local(kernel),
    argv: argv.slice(),
    size: displaySize(size),
    memoryMiB,
    signal,
    file: file && {
      url: local(file.url),
      sha256: file.sha256,
      name: file.name,
      executable: file.executable,
    },
    disk: disk === undefined ? undefined : validateDisk(disk, local),
  }
}
