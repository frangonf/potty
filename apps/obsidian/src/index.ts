// The plugin resolves CommonJS helpers from the emitted directory.
import { createRequire } from 'node:module'
export const createPlugin: typeof import('./plugin.ts').default = createRequire(
  import.meta.url,
)('../../../dist/runtime/apps/obsidian/plugin.cjs')
