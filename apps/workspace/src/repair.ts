import {
  bundleIdentity,
  MAX_BUNDLE_BYTES,
  parseBundle,
} from '../../../packages/protocol/src/bundle.ts'
import { digest, fileManifest } from '../../../packages/protocol/src/files.ts'
import {
  MAX_PATCH_BYTES,
  parsePatch,
  withScript,
} from '../../../packages/protocol/src/patch.ts'
import { filterRows } from '../../../packages/session/src/reduce.ts'
import type { verifyPatch } from '../../../packages/session/src/verify.ts'

const limits = {
  'failure.json': MAX_BUNDLE_BYTES,
  'reduced.json': MAX_BUNDLE_BYTES,
  'patch.json': MAX_PATCH_BYTES,
  'evidence.json': 1024,
}

async function read(file: File) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      await file.arrayBuffer(),
    )
  } catch {
    throw Error('Could not read ' + file.name + ' as UTF-8.')
  }
}

async function failure(file: File) {
  const text = await read(file)
  const base = await parseBundle(text).catch(() => {
    throw Error(file.name + ' is invalid or requires another guest build.')
  })
  const manifest = await fileManifest(base.files)
  if (
    base.recipe !== 'filter' ||
    base.exitCode !== 0 ||
    manifest[2]!.sha256 === base.outputSha256
  )
    throw Error(file.name + ' must record a filter mismatch with exit 0.')
  return { ...base, manifest }
}

type Failure = Awaited<ReturnType<typeof failure>>

// The reducer trims only paired rows at the edges. Repeated rows may give
// more than one possible start until we have observed both actual outputs.
function reductionStarts(base: Failure, reduced: Failure) {
  const input = filterRows(base.files[1]!.bytes)
  const expected = filterRows(base.files[2]!.bytes)
  const part = filterRows(reduced.files[1]!.bytes)
  const wanted = filterRows(reduced.files[2]!.bytes)
  if (
    !input ||
    input.length !== expected?.length ||
    !part ||
    part.length !== wanted?.length ||
    part.length >= input.length ||
    base.manifest[0]!.sha256 !== reduced.manifest[0]!.sha256
  )
    return []
  const starts: number[] = []
  for (let i = 0; i <= input.length - part.length; i++) {
    if (
      part.every(
        (line, j) => line === input[i + j] && wanted[j] === expected[i + j],
      )
    )
      starts.push(i + 1)
  }
  return starts
}

export function matchesReduction(
  { base, reduced, starts }: Repair,
  original: Uint8Array,
  smaller: Uint8Array,
): boolean {
  const output = filterRows(original)
  const part = filterRows(smaller)
  const expected = filterRows(base.files[2]!.bytes)!
  const wanted = filterRows(reduced.files[2]!.bytes)!
  if (output?.length !== expected.length || part?.length !== wanted.length)
    return false
  const at = output.findIndex((line, i) => line !== expected[i])
  const index = part.findIndex((line, i) => line !== wanted[i])
  return (
    at >= 0 &&
    index >= 0 &&
    starts.includes(at - index + 1) &&
    output[at] === part[index]
  )
}

// Reconstruct the entire CLI evidence, including the candidate ID, from
// just the claimed exit and output digest. The guest still has to prove it.
async function claim(
  base: Failure,
  patch: string,
  script: string,
  text: string,
) {
  try {
    const { exitCode, outputSha256 } = JSON.parse(text)
    const candidate = await bundleIdentity(
      'filter',
      withScript(base, script),
      exitCode,
      outputSha256,
    )
    const evidence: Awaited<ReturnType<typeof verifyPatch>> = {
      version: 1,
      base: base.id,
      patchSha256: await digest(new TextEncoder().encode(patch)),
      candidate: candidate.id,
      passed: exitCode === 0 && outputSha256 === base.manifest[2]!.sha256,
      exitCode,
      outputSha256,
    }
    if (JSON.stringify(evidence) === text)
      return { evidence, proposal: candidate.manifest.files[0]! }
  } catch {
    // Don't echo the JSON, which could contain private or misleading text.
  }
  throw Error(
    'evidence.json is invalid or inconsistent with the original and patch.',
  )
}

export type Repair = Awaited<ReturnType<typeof inspectRepair>>

export async function inspectRepair(files: ArrayLike<File>) {
  // Reject duplicates, unknown files and oversized selections before any read.
  const invalid =
    'Select exactly failure.json, reduced.json, patch.json and evidence.json together.'
  if (files.length !== Object.keys(limits).length) throw Error(invalid)
  const selected = new Map(Array.from(files, (file) => [file.name, file]))
  for (const [name, limit] of Object.entries(limits)) {
    const file = selected.get(name)
    if (!file) throw Error(invalid)
    if (file.size > limit) throw Error(name + ' is too large.')
  }
  const base = await failure(selected.get('failure.json')!)
  const reduced = await failure(selected.get('reduced.json')!)
  const starts = reductionStarts(base, reduced)
  if (!starts.length)
    throw Error(
      'reduced.json must keep the original script and a smaller block of paired rows.',
    )
  const patch = await read(selected.get('patch.json')!)
  let script: string
  try {
    script = parsePatch(base, patch)
  } catch {
    throw Error('patch.json must change only filter.sh for this exact failure.')
  }
  const proof = await claim(
    base,
    patch,
    script,
    await read(selected.get('evidence.json')!),
  )
  return { base, reduced, starts, patch, script, ...proof }
}
