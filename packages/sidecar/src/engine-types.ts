import type {
  CellFlags,
  Ghostty,
  Key,
  KeyAction,
} from '@gkoreli/ghostty-vt-js/browser-terminal'
// The wrapper ships these modules without exporting them. Types only.
import type { installEffects } from '../node_modules/@gkoreli/ghostty-vt-js/dist/browser-terminal/vt/effects.js'
import type { pasteText } from '../node_modules/@gkoreli/ghostty-vt-js/dist/wasm/paste.js'

/** What the shared adapter needs from the pinned wrapper. */
export type Engine = {
  CellFlags: typeof CellFlags
  Key: typeof Key
  KeyAction: typeof KeyAction
  installEffects: typeof installEffects
  pasteText: typeof pasteText
  /** Node passes Buffer, which its PTY binding requires. */
  Bytes?: { from(data: ArrayLike<number>): Uint8Array }
}
export type EngineInstance = Parameters<typeof Ghostty.fromInstance>[0]
