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
