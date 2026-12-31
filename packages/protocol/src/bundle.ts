import {
  digest,
  fileManifest,
  GUEST_BUILD,
  recipeArgv,
  validateRecipe,
} from './files.ts'
import type { Recipe, WorkFile } from './files.ts'

export const MAX_BUNDLE_BYTES = 128 * 1024
const encoder = new TextEncoder()
const invalid = () => Error('Invalid or incompatible Potty bundle.')
const empty = new Uint8Array()

function encode(bytes: Uint8Array) {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}

// A claimed result can be checked for consistency without possessing stdout.
// Its ID alone says nothing about whether the command produced that result.
export async function bundleIdentity(
  recipe: Recipe,
  files: WorkFile[],
  exitCode: number,
  outputSha256: string,
) {
  validateRecipe(recipe, files)
  if (
    !Number.isInteger(exitCode) ||
    exitCode < 0 ||
    exitCode > 255 ||
    (recipe === 'cmp' && exitCode > 1) ||
    (recipe === 'sort' && exitCode !== 0) ||
    typeof outputSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(outputSha256) ||
    (recipe === 'cmp' && outputSha256 !== (await digest(empty)))
  )
    throw invalid()
  const manifest = {
    version: recipe === 'cmp' ? 1 : recipe === 'sort' ? 2 : 3,
    recipe,
    guest: GUEST_BUILD,
    directory: '/work',
    argv: recipeArgv(recipe),
    locale: 'C',
    network: false,
    files: await fileManifest(files),
    exitCode,
    outputSha256,
  }
  const header = encoder.encode(JSON.stringify(manifest))
  if (header.length > 8192) throw invalid()
  return { manifest, id: await digest(header) }
}

async function pack(
  recipe: Recipe,
  files: WorkFile[],
  exitCode: number,
  outputSha256: string,
) {
  return JSON.stringify({
    ...(await bundleIdentity(recipe, files, exitCode, outputSha256)),
    inputs: files.map((f) => encode(f.bytes)),
  })
}

export async function createBundle(
  recipe: Recipe,
  files: WorkFile[],
  result: { exitCode: number; stdout: Uint8Array },
): Promise<string> {
  validateRecipe(recipe, files)
  const copy = files.map((f) => ({
    path: f.path,
    bytes: new Uint8Array(f.bytes),
  }))
  if (recipe === 'sort' && result.stdout.length !== copy[0]!.bytes.length)
    throw invalid()
  return pack(
    recipe,
    copy,
    result.exitCode,
    await digest(recipe === 'cmp' ? empty : result.stdout),
  )
}

// Reconstruct the one permitted encoding. This rejects duplicate JSON keys,
// extra fields, changed bytes, unsupported builds and alternate command lines.
export async function parseBundle(text: string): Promise<{
  recipe: Recipe
  files: WorkFile[]
  id: string
  exitCode: number
  outputSha256: string
}> {
  if (
    typeof text !== 'string' ||
    text.length > MAX_BUNDLE_BYTES ||
    encoder.encode(text).length > MAX_BUNDLE_BYTES
  )
    throw invalid()
  try {
    const { manifest, inputs, id } = JSON.parse(text)
    const { recipe, exitCode, outputSha256 } = manifest
    if (
      !Array.isArray(inputs) ||
      inputs.length > 3 ||
      !Array.isArray(manifest.files) ||
      manifest.files.length !== inputs.length
    )
      throw invalid()
    const files = inputs.map((data, i) => {
      if (typeof data !== 'string') throw invalid()
      return {
        path: manifest.files[i].path,
        bytes: Uint8Array.from(atob(data), (c) => c.charCodeAt(0)),
      }
    })
    if (text !== (await pack(recipe, files, exitCode, outputSha256)))
      throw invalid()
    return { recipe, files, id, exitCode, outputSha256 }
  } catch {
    throw invalid()
  }
}
