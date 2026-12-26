import type { WorkFile } from '../../../packages/protocol/src/files.ts'

// Compare validated selections, including empty files, without decoding binary data.
export function fileChanges(before: WorkFile[], after: WorkFile[]) {
  const prior = new Map(before.map((file) => [file.path, file.bytes]))
  const next = new Map(after.map((file) => [file.path, file.bytes]))
  const changes = []
  for (const path of new Set([...prior.keys(), ...next.keys()])) {
    const a = prior.get(path)
    const b = next.get(path)
    if (a && b && a.length === b.length && a.every((byte, i) => byte === b[i]))
      continue
    changes.push({ path, before: a, after: b })
  }
  return changes
}
