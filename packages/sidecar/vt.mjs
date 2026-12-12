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
const root = new URL(import.meta.resolve('@gkoreli/ghostty-vt-js/package.json'))
const { installEffects } = await import(
  new URL('dist/browser-terminal/vt/effects.js', root)
)
const { pasteText } = await import(new URL('dist/wasm/paste.js', root))
const hashes = {
  '1.0.2': 'db63f0ed3525b5b562bdc80158bdca2bbdc1e978f8db5baf28d0db56b3fbdc2a',
  '1.1.0': '88a0576be140e0e2202b8308973f72dc4a218a0802f3223593fadcb816a2101b',
}
export function verifyModule(bytes, version) {
  if (createHash('sha256').update(bytes).digest('hex') !== hashes[version])
    throw new Error('Unexpected WASM checksum for ' + version)
}
export async function loadWasm(file) {
  const version = file ? '1.1.0' : '1.0.2'
  const bytes = readFileSync(
    file || new URL(import.meta.resolve('@gkoreli/ghostty-vt-js/wasm')),
  )
  verifyModule(bytes, version)
  const module = await WebAssembly.compile(bytes)
  return {
    version,
    createTerminal(options) {
      const engine = Ghostty.fromInstance(new WebAssembly.Instance(module, {}))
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
