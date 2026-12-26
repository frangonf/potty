import { createBundle, parseBundle } from '../../protocol/src/bundle.ts'
import {
  digest,
  filterPasses,
  type WorkFile,
} from '../../protocol/src/files.ts'
import { parsePatch, withScript } from '../../protocol/src/patch.ts'

// The caller supplies one fresh offline guest per invocation. Give each run
// private bytes and compare results against data the runner never owned.
export async function verifyPatch(
  baseline: Awaited<ReturnType<typeof parseBundle>>,
  patch: string,
  run: (files: WorkFile[]) => Promise<{ exitCode: number; stdout: Uint8Array }>,
) {
  const base = structuredClone(baseline)
  const candidate = withScript(base, parsePatch(base, patch))
  async function check(files: WorkFile[]) {
    const result = await run(structuredClone(files))
    const passed = filterPasses(files, result)
    const saved = await parseBundle(await createBundle('filter', files, result))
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
    patchSha256: await digest(new TextEncoder().encode(patch)),
    candidate: after.id,
    passed: after.passed,
    exitCode: after.exitCode,
    outputSha256: after.outputSha256,
  }
}
