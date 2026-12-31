import {
  filterPasses,
  validateRecipe,
  type WorkFile,
} from '../../protocol/src/files.ts'

type Run = (
  script: Uint8Array,
  input: Uint8Array,
) => Promise<{ exitCode: number; stdout: Uint8Array }>

// Validate every case before the caller provisions even the public guest.
// Both the offline and hosted verifiers keep the oracle outside each run.
export function prepareWithheld(
  base: string,
  candidate: WorkFile[],
  suite: unknown,
) {
  validateRecipe('filter', candidate)
  if (
    !suite ||
    typeof suite !== 'object' ||
    Object.keys(suite).length !== 2 ||
    !('base' in suite) ||
    suite.base !== base ||
    !('cases' in suite) ||
    !Array.isArray(suite.cases) ||
    suite.cases.length < 1 ||
    suite.cases.length > 4
  )
    throw Error('Missing verification suite.')
  const seen = new Set([new TextDecoder().decode(candidate[1]!.bytes)])
  const withheld: WorkFile[][] = []
  const script = {
    path: 'filter.sh',
    bytes: new Uint8Array(candidate[0]!.bytes),
  }
  const encode = (text: string) => new TextEncoder().encode(text)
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
      script,
      { path: 'input.txt', bytes: encode(entry.input) },
      { path: 'expected.txt', bytes: encode(entry.expected) },
    ]
    validateRecipe('filter', files)
    withheld.push(files)
  }
  return async (run: Run) => {
    let passed = true
    // Run the full suite, even after a mismatch. Return no case metadata.
    for (const files of withheld) {
      const result = await run(script.bytes.slice(), files[1]!.bytes.slice())
      if (!filterPasses(files, result)) passed = false
    }
    return passed
  }
}
