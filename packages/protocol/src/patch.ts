import type { parseBundle } from './bundle.ts'
import { MAX_RECIPE_BYTES, validateRecipe } from './files.ts'

type Base = Awaited<ReturnType<typeof parseBundle>>
// Each allowed byte needs at most two JSON characters (newline, backslash, quote).
export const MAX_PATCH_BYTES = 2 * MAX_RECIPE_BYTES + 256

export function withScript(base: Base, script: string) {
  if (
    base.recipe !== 'filter' ||
    typeof script !== 'string' ||
    script.length > MAX_RECIPE_BYTES
  )
    throw Error('Expected a bounded filter script.')
  const files = [
    { path: 'filter.sh', bytes: new TextEncoder().encode(script) },
    ...base.files.slice(1),
  ]
  validateRecipe('filter', files)
  return files
}

export function createPatch(base: Base, script: string): string {
  withScript(base, script)
  if (script === new TextDecoder().decode(base.files[0]!.bytes))
    throw Error('No changes to review.')
  return JSON.stringify({
    version: 1,
    base: base.id,
    path: 'filter.sh',
    script,
  })
}

export function parsePatch(base: Base, text: string): string {
  if (typeof text === 'string' && text.length <= MAX_PATCH_BYTES) {
    try {
      const { script } = JSON.parse(text)
      if (createPatch(base, script) === text) return script
    } catch {
      // Never include untrusted script contents or JSON fragments in diagnostics.
    }
  }
  throw Error('Invalid patch for this bundle.')
}

// Keep the scripted fork's original download format. Its exitCode is a
// claim about the replacement. Only a fresh cmp can establish the result.
function comparison(base: Base, replacement: string) {
  if (
    base.recipe !== 'cmp' ||
    base.exitCode !== 1 ||
    typeof replacement !== 'string' ||
    replacement.length > MAX_RECIPE_BYTES
  )
    throw Error('Expected a bounded change to a failed comparison.')
  const path = 'actual.txt'
  const files = base.files.map((file) => {
    if (file.path !== path) return file
    if (replacement === new TextDecoder().decode(file.bytes))
      throw Error('No changes to review.')
    return { path, bytes: new TextEncoder().encode(replacement) }
  })
  validateRecipe('cmp', files)
  const text = JSON.stringify({
    base: base.id,
    path,
    replacement,
    recipe: 'cmp',
    exitCode: 0,
  })
  return { text, files, path, replacement }
}

export function createComparisonChange(base: Base, replacement: string) {
  return comparison(base, replacement).text
}

export function parseComparisonChange(base: Base, text: string) {
  if (typeof text === 'string' && text.length <= MAX_PATCH_BYTES) {
    try {
      const change = comparison(base, JSON.parse(text).replacement)
      if (text === change.text) return change
    } catch {
      // Do not echo untrusted input.
    }
  }
  throw Error('Invalid comparison change for this bundle.')
}
