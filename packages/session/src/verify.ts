import { createBundle, parseBundle } from '../../protocol/src/bundle.ts'
import {
  digest,
  filterPasses,
  type WorkFile,
} from '../../protocol/src/files.ts'
import {
  parseComparisonChange,
  parsePatch,
  withScript,
} from '../../protocol/src/patch.ts'

type Base = Awaited<ReturnType<typeof parseBundle>>
type Run = (
  files: WorkFile[],
) => Promise<{ exitCode: number; stdout: Uint8Array }>

export async function verifyPatch(baseline: Base, patch: string, run: Run) {
  const base = structuredClone(baseline)
  const candidate = withScript(base, parsePatch(base, patch))
  return verify(base, patch, candidate, run)
}

export async function verifyComparison(
  baseline: Base,
  patch: string,
  run: Run,
) {
  const base = structuredClone(baseline)
  const { files } = parseComparisonChange(base, patch)
  return verify(base, patch, files, run)
}

// The caller supplies one fresh offline guest per invocation. Give each run
// private bytes and compare results against data the runner never owned.
async function verify(
  base: Base,
  patch: string,
  candidate: WorkFile[],
  run: Run,
) {
  const { recipe } = base
  async function check(files: WorkFile[]) {
    const result = await run(structuredClone(files))
    const passed =
      recipe === 'cmp' ? result.exitCode === 0 : filterPasses(files, result)
    const saved = await parseBundle(await createBundle(recipe, files, result))
    return {
      passed,
      id: saved.id,
      exitCode: saved.exitCode,
      outputSha256: saved.outputSha256,
    }
  }
  const before = await check(base.files)
  if (before.passed || before.id !== base.id)
    throw Error('Could not reproduce the original failure. Candidate skipped.')
  const after = await check(candidate)
  return {
    version: 1,
    base: base.id,
    ...(recipe === 'cmp' ? { recipe, baselineExitCode: before.exitCode } : {}),
    patchSha256: await digest(new TextEncoder().encode(patch)),
    candidate: after.id,
    passed: after.passed,
    exitCode: after.exitCode,
    outputSha256: after.outputSha256,
  }
}
