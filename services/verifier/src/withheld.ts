import {
  MAX_BUNDLE_BYTES,
  parseBundle,
} from '../../../packages/protocol/src/bundle.ts'
import {
  digest,
  filterPasses,
  type WorkFile,
} from '../../../packages/protocol/src/files.ts'
import { prepareWithheld } from '../../../packages/session/src/withheld.ts'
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
  const withheld = prepareWithheld(
    base.id,
    candidate,
    JSON.parse(secret ?? 'null'),
  )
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
    const passed = publicPassed && (await withheld(run))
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
