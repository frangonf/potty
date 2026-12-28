import { makeAdapter, version } from './engine.ts'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { CreateTerminal } from './types.ts'

// The wrapper bundles this official module. A supplied file must be the same one.
export { version }
const sha256 =
  '88a0576be140e0e2202b8308973f72dc4a218a0802f3223593fadcb816a2101b'

export function verifyModule(bytes: Uint8Array) {
  if (createHash('sha256').update(bytes).digest('hex') !== sha256)
    throw new Error('Unexpected WASM checksum for ' + version)
}

export async function loadWasm(
  file?: string | URL,
): Promise<{ version: string; createTerminal: CreateTerminal }> {
  const bytes = readFileSync(
    file || new URL(import.meta.resolve('@gkoreli/ghostty-vt-js/wasm')),
  )
  verifyModule(bytes)
  const module = await WebAssembly.compile(bytes)
  return {
    version,
    createTerminal: makeAdapter(module, Buffer),
  }
}
