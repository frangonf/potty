import {
  MAX_BUNDLE_BYTES,
  parseBundle,
} from '../../../packages/protocol/src/bundle.ts'
import {
  digest,
  filterPasses,
  validateRecipe,
  type WorkFile,
} from '../../../packages/protocol/src/files.ts'
import {
  MAX_PATCH_BYTES,
  parsePatch,
  withScript,
} from '../../../packages/protocol/src/patch.ts'
import type { Run } from './api.ts'

export const MAX_PROPOSAL_BYTES = 2 * (MAX_BUNDLE_BYTES + MAX_PATCH_BYTES) + 64
const encode = (value: string) => new TextEncoder().encode(value)

export async function parseProposal(body: string) {
  const { bundle, patch } = JSON.parse(body)
  if (
    typeof bundle !== 'string' ||
    typeof patch !== 'string' ||
    JSON.stringify({ bundle, patch }) !== body
  )
    throw Error('Expected canonical bundle and patch.')
  const base = await parseBundle(bundle)
  const proposal = parsePatch(base, patch)
  return { base, proposal, patchSha256: await digest(encode(patch)) }
}

// Validate the entire suite before provisioning even the baseline guest.
export async function prepareVerification(body: string, secret?: string) {
  const { base, proposal, patchSha256 } = await parseProposal(body)
  const candidate = withScript(base, proposal)
  const suite = JSON.parse(secret ?? 'null')
  if (
    suite?.base !== base.id ||
    !Array.isArray(suite.cases) ||
    suite.cases.length < 1 ||
    suite.cases.length > 4
  )
    throw Error('Missing verification suite.')
  const seen = new Set([new TextDecoder().decode(candidate[1]!.bytes)])
  const withheld: WorkFile[][] = []
  for (const entry of suite.cases) {
    if (
      typeof entry?.input !== 'string' ||
      typeof entry.expected !== 'string' ||
      Object.keys(entry).length !== 2 ||
      seen.has(entry.input)
    )
      throw Error('Invalid verification case.')
    seen.add(entry.input)
    const files = [
      candidate[0]!,
      { path: 'input.txt', bytes: encode(entry.input) },
      { path: 'expected.txt', bytes: encode(entry.expected) },
    ]
    validateRecipe('filter', files)
    withheld.push(files)
  }
  return async (run: Run) => {
    const check = (files: WorkFile[]) =>
      run(files[0]!.bytes.slice(), files[1]!.bytes.slice())
    const before = await check(base.files)
    const matches =
      before.exitCode === base.exitCode &&
      (await digest(before.stdout)) === base.outputSha256
    const publicPassed =
      matches &&
      !filterPasses(base.files, before) &&
      filterPasses(candidate, await check(candidate))
    let passed = publicPassed
    // Do the full set after the public check. No per-case metadata or logs.
    if (publicPassed)
      for (const files of withheld)
        if (!filterPasses(files, await check(files))) passed = false
    return {
      target: 'cloudflare',
      base: base.id,
      patchSha256,
      matches,
      publicPassed,
      passed,
    }
  }
}
