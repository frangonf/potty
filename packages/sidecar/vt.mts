import { makeAdapter } from './engine.mjs'
// The pinned wrapper has two private imports. Re-run the contract suite on every upgrade.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  CellFlags,
  Ghostty,
  Key,
  KeyAction,
} from '@gkoreli/ghostty-vt-js/browser-terminal'
import type { Engine, EngineInstance } from './src/engine.ts'

import type { CreateTerminal } from './src/types.ts'

const root = new URL(import.meta.resolve('@gkoreli/ghostty-vt-js/package.json'))

const { installEffects }: Pick<Engine, 'installEffects'> = await import(
  new URL('dist/browser-terminal/vt/effects.js', root).href
)

const { pasteText }: Pick<Engine, 'pasteText'> = await import(
  new URL('dist/wasm/paste.js', root).href
)
// The wrapper bundles this official module. A supplied file must be the same one.
export const version = '1.1.0'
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
    createTerminal(options) {
      const engine = Ghostty.fromInstance(
        new WebAssembly.Instance(module, {}) as unknown as EngineInstance,
      )
      if (engine.version !== version)
        throw new Error('Unexpected libghostty-vt version')
      return adapter(engine, options)
    },
  }
}

const adapter = makeAdapter({
  CellFlags,
  Key,
  KeyAction,
  installEffects,
  pasteText,
  Bytes: Buffer,
})
