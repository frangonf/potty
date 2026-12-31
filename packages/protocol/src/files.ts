// The default image is embedded in the pinned Unkernel module.
export const GUEST_BUILD =
  '462be42ae29e3b0797dbb49fd55bf1a092d8b7f31c4dcd781c42038edd52d61b'
export type WorkFile = { path: string; bytes: Uint8Array }
export type Recipe = 'cmp' | 'sort' | 'filter'
export const MAX_WORK_BYTES = 1024 * 1024
export const MAX_RECIPE_BYTES = 65536

export async function digest(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))
  return Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}

export async function fileManifest(files: WorkFile[]) {
  validateFiles(files)
  return Promise.all(
    files.map(async ({ path, bytes }) => ({
      path,
      size: bytes.length,
      sha256: await digest(bytes),
    })),
  )
}

export function validatePaths(paths: unknown): asserts paths is string[] {
  if (!Array.isArray(paths) || paths.length > 32)
    throw Error('Select at most 32 files.')
  const names: string[] = []
  for (const path of paths) {
    if (typeof path !== 'string' || path.length > 240)
      throw Error('Invalid project path.')
    const parts = path.split('/')
    if (
      parts.length > 8 ||
      parts.some((p) => !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/.test(p))
    )
      throw Error(
        'Use relative names under /work without hidden files or special characters.',
      )
    if (
      names.some(
        (name) =>
          name === path ||
          path.startsWith(name + '/') ||
          name.startsWith(path + '/'),
      )
    )
      throw Error('Duplicate or overlapping project paths.')
    names.push(path)
  }
}

// A file can come directly from another same-origin editor window. Read
// the intrinsic typed-array brand across realms, ignoring a user-provided
// Symbol.toStringTag or a Uint8Array prototype without a real backing view.
const arrayKind = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  Symbol.toStringTag,
)!.get!
export function isByteArray(value: unknown): boolean {
  return arrayKind.call(value) === 'Uint8Array'
}

export function validateFiles(files: unknown): asserts files is WorkFile[] {
  if (!Array.isArray(files) || files.length > 32)
    throw Error('Select at most 32 files.')
  let size = 0
  for (const file of files) {
    if (
      !file ||
      typeof file !== 'object' ||
      Object.keys(file).length !== 2 ||
      !Object.hasOwn(file, 'path') ||
      !Object.hasOwn(file, 'bytes') ||
      !isByteArray(file.bytes)
    )
      throw Error('Invalid project file.')
    size += file.bytes.byteLength
    if (size > MAX_WORK_BYTES) throw Error('Project exceeds 1 MiB.')
  }
  validatePaths(files.map((f) => f.path))
}

export function recipeArgv(recipe: Recipe): string[] {
  if (recipe === 'cmp')
    return ['/bin/busybox', 'cmp', '/work/expected.txt', '/work/actual.txt']
  if (recipe === 'sort') return ['/bin/busybox', 'sort', '/work/input.txt']
  if (recipe === 'filter')
    return ['/bin/busybox', 'sh', '/work/filter.sh', '/work/input.txt']
  throw Error('Unsupported recipe.')
}

export function recipePaths(recipe: Recipe): string[] {
  const paths = recipeArgv(recipe)
    .slice(2)
    .map((p) => p.slice('/work/'.length))
  if (recipe === 'filter') paths.push('expected.txt')
  return paths
}

// The test oracle belongs to the caller, outside the script's guest.
export function runtimeFiles(recipe: Recipe, files: WorkFile[]): WorkFile[] {
  return recipe === 'filter'
    ? files.filter((f) => f.path !== 'expected.txt')
    : files
}

export function filterPasses(
  files: WorkFile[],
  result: { exitCode: number; stdout: Uint8Array },
): boolean {
  validateRecipe('filter', files)
  const expected = files[2]!.bytes
  return (
    result.exitCode === 0 &&
    result.stdout.length === expected.length &&
    expected.every((byte, i) => byte === result.stdout[i])
  )
}

export function validateRecipe(
  recipe: unknown,
  files: unknown,
): asserts files is WorkFile[] {
  if (recipe !== 'cmp' && recipe !== 'sort' && recipe !== 'filter')
    throw Error('Unsupported recipe.')
  validateFiles(files)
  const paths = recipePaths(recipe)
  if (
    files.length !== paths.length ||
    !files.every((f, i) =>
      recipe === 'filter' ? f.path === paths[i] : paths.includes(f.path),
    )
  )
    throw Error('Select exactly the files required by this recipe.')
  if (files.reduce((n, f) => n + f.bytes.byteLength, 0) > MAX_RECIPE_BYTES)
    throw Error('Recipe inputs exceed 64 KiB.')
  for (const { bytes } of files) {
    if (bytes.some((byte) => byte !== 10 && (byte < 32 || byte > 126)))
      throw Error('Use printable ASCII text with LF line endings.')
    if (recipe === 'sort' && bytes.at(-1) !== 10)
      throw Error('End the sort input with a newline.')
  }
}
