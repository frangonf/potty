import {
  MAX_RECIPE_BYTES,
  validateRecipe,
  type WorkFile,
} from '../../protocol/src/files.ts'

type Result = { exitCode: number; stdout: Uint8Array }

export function filterRows(bytes: Uint8Array) {
  if (
    bytes.length > MAX_RECIPE_BYTES ||
    bytes.at(-1) !== 10 ||
    bytes.some((b) => b !== 10 && (b < 32 || b > 126))
  )
    return
  const lines = new TextDecoder().decode(bytes).slice(0, -1).split('\n')
  if (lines.length <= 256) return lines
}

// The caller supplies a zero-exit baseline and a fresh guest per attempt.
// Keep the original first differing row. Trim only paired rows at the edges.
export async function reduceFilter(
  files: WorkFile[],
  stdout: Uint8Array,
  run: (files: WorkFile[]) => Promise<Result>,
): Promise<{ files: WorkFile[]; result: Result; runs: number } | undefined> {
  validateRecipe('filter', files)
  const input = filterRows(files[1]!.bytes)
  const expected = filterRows(files[2]!.bytes)
  const actual = filterRows(stdout)
  if (
    !input ||
    input.length < 2 ||
    expected?.length !== input.length ||
    actual?.length !== input.length
  )
    return
  const at = actual.findIndex((value, i) => value !== expected[i])
  if (at < 0) return

  // Keep the baseline and the candidate to be confirmed independent of
  // buffers owned by the caller or a previous guest.
  const script = {
    path: files[0]!.path,
    bytes: new Uint8Array(files[0]!.bytes),
  }
  let start = 0,
    end = input.length,
    runs = 0
  let best: { files: WorkFile[]; result: Result } | undefined
  const attempt = async (left: number, right: number) => {
    const slice = (lines: string[]) =>
      new TextEncoder().encode(lines.slice(left, right).join('\n') + '\n')
    const candidate = [
      script,
      { path: 'input.txt', bytes: slice(input) },
      { path: 'expected.txt', bytes: slice(expected) },
    ]
    runs++
    const result = await run(structuredClone(candidate))
    const out = filterRows(result.stdout)
    if (
      result.exitCode !== 0 ||
      out?.length !== right - left ||
      out.findIndex((v, i) => v !== expected[i + left]) !== at - left ||
      out[at - left] !== actual[at]
    )
      return
    start = left
    end = right
    best = {
      files: candidate,
      result: { exitCode: 0, stdout: new Uint8Array(result.stdout) },
    }
  }

  await attempt(at, at + 1)
  // Greedy bounded search. Leave one run to check repeatability.
  for (let drop = 128; drop >= 1 && runs < 9; drop /= 2) {
    if (start + drop <= at && end - start - drop > 1)
      await attempt(start + drop, end)
    if (runs < 9 && end - drop > at && end - start - drop > 1)
      await attempt(start, end - drop)
  }
  if (!best) return
  const confirm = await run(structuredClone(best.files))
  const previous = best.result.stdout
  if (
    confirm.exitCode !== 0 ||
    confirm.stdout.length !== previous.length ||
    !previous.every((value, i) => value === confirm.stdout[i])
  )
    return
  return { ...best, runs: runs + 1 }
}
