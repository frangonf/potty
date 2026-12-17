// The host and manager locate child processes relative to their emitted files.
import { createRequire } from 'node:module'
export { loadWasm } from './vt.ts'
export { createShellLaunch, resolveShell } from './shell.ts'
const load = createRequire(import.meta.url)
export const {
  projectBinding,
  connectProject,
}: typeof import('./host.ts').default = load(
  '../../../dist/runtime/packages/sidecar/host.cjs',
)
export const { startManager }: typeof import('./manager.ts') = await import(
  new URL('../../../dist/runtime/packages/sidecar/manager.mjs', import.meta.url)
    .href
)
